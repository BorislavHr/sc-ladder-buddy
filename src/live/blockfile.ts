// Reads the index of StarCraft: Remastered's browser cache (Chromium's "blockfile" disk cache) without opening it for
// writing: the URL of every cached entry and when the game last used it. SC:R's loading screen is a web page that asks
// the game's local API for each player's profile, and those requests land in this cache, so a new game shows up here a
// few seconds before it starts. Only the entry index is read, and of the responses only the pictures of maps (map-picture.ts).
//
// Format (Chromium net/disk_cache/blockfile): each data_N file has an 8192-byte header, then fixed-size blocks.
// data_0 holds 36-byte rankings nodes (last used / last modified times); data_1 holds 256-byte entries with the key.
import { readFileSync } from "node:fs";
import path from "node:path";

const HEADER_SIZE = 8192;
const BLOCK_MAGIC = 0xc104cac3;
const ENTRY_SIZE = 256;
const RANKINGS_SIZE = 36;
const KEY_OFFSET = 96;
/** In an entry, the size and address of its second stream: the response body (the first is the headers). */
const BODY_SIZE_OFFSET = 44, BODY_ADDRESS_OFFSET = 60;
/** Microseconds between 1601-01-01 (Windows/Chromium time) and 1970-01-01. */
const EPOCH_DELTA_US = 11_644_473_600_000_000n;

export type CacheEntry = {
  key: string;
  /** When the entry was created, in ms since 1970. */
  createdAt: number;
  /** When the game last read or wrote it, in ms since 1970; the creation time when the rankings node is missing. */
  lastUsedAt: number;
  /** The f_ file that holds the response, for one too large for the block files, and its size. */
  body?: { file: string; size: number };
};

/** Chromium time (µs since 1601) to ms since 1970; 0 for an empty or impossible value. */
export function chromiumTimeToMs(value: bigint): number {
  if (value <= EPOCH_DELTA_US) return 0;
  const ms = Number((value - EPOCH_DELTA_US) / 1000n);
  return Number.isFinite(ms) && ms < 32_503_680_000_000 ? ms : 0;
}

type Address = { fileType: number; blocks: number; file: number; start: number };

/** A CacheAddr: bit 31 set when in use, file type in bits 28-30, block count - 1 in 24-25, file in 16-23, start block in 0-15. */
export function decodeAddress(value: number): Address | null {
  if (!(value & 0x8000_0000)) return null;
  const fileType = (value >>> 28) & 0x7;
  if (fileType === 0) return null; // A separate f_ file: not a block.
  return { fileType, blocks: ((value >>> 24) & 0x3) + 1, file: (value >>> 16) & 0xff, start: value & 0xffff };
}

/** The name of the separate file that an address points to; null for a block or an empty address. */
export function externalFile(value: number): string | null {
  return value >>> 28 === 8 ? `f_${(value & 0x0fff_ffff).toString(16).padStart(6, "0")}` : null;
}

function validBlockFile(buffer: Buffer | undefined, size: number): buffer is Buffer {
  return Boolean(buffer && buffer.length >= HEADER_SIZE && buffer.readUInt32LE(0) === BLOCK_MAGIC && buffer.readInt32LE(12) === size);
}

/**
 * Every entry in the given block files whose key matches. files maps a file number (0 for data_0, 1 for data_1...) to its
 * bytes. Entries are looked for in the 256-byte entry file(s); a torn or half-written entry is skipped.
 */
export function readEntries(files: Map<number, Buffer>, keyFilter: (key: string) => boolean): CacheEntry[] {
  const rankings = files.get(0);
  const haveRankings = validBlockFile(rankings, RANKINGS_SIZE);
  const entries: CacheEntry[] = [];
  for (const [, buffer] of [...files].sort(([a], [b]) => a - b)) {
    if (!validBlockFile(buffer, ENTRY_SIZE)) continue;
    for (let offset = HEADER_SIZE; offset + ENTRY_SIZE <= buffer.length; offset += ENTRY_SIZE) {
      const keyLength = buffer.readInt32LE(offset + 32);
      const longKey = buffer.readUInt32LE(offset + 36);
      // Inline keys only: the keys looked for are short, and a long key lives elsewhere.
      if (keyLength <= 0 || longKey !== 0 || keyLength > ENTRY_SIZE * 4 - KEY_OFFSET) continue;
      if (offset + KEY_OFFSET + keyLength > buffer.length) continue;
      const key = buffer.toString("latin1", offset + KEY_OFFSET, offset + KEY_OFFSET + keyLength);
      if (!keyFilter(key)) continue;
      const createdAt = chromiumTimeToMs(buffer.readBigUInt64LE(offset + 24));
      let lastUsedAt = 0;
      const node = decodeAddress(buffer.readUInt32LE(offset + 8));
      if (haveRankings && node && node.fileType === 1 && node.file === 0) {
        const at = HEADER_SIZE + node.start * RANKINGS_SIZE;
        if (at + RANKINGS_SIZE <= rankings.length) lastUsedAt = chromiumTimeToMs(rankings.readBigUInt64LE(at));
      }
      const file = externalFile(buffer.readUInt32LE(offset + BODY_ADDRESS_OFFSET));
      entries.push({ key, createdAt, lastUsedAt: Math.max(lastUsedAt, createdAt), ...(file ? { body: { file, size: buffer.readInt32LE(offset + BODY_SIZE_OFFSET) } } : {}) });
    }
  }
  return entries;
}

/**
 * Reads data_0 (rankings) and data_1 (entries) from a cache folder. Files the game is using are only read; a missing or
 * locked file gives no entries rather than an error.
 */
export function readCacheFolder(folder: string, keyFilter: (key: string) => boolean): CacheEntry[] {
  const files = new Map<number, Buffer>();
  for (const number of [0, 1]) {
    try { files.set(number, readFileSync(path.join(folder, `data_${number}`))); } catch { /* not there or busy */ }
  }
  return readEntries(files, keyFilter);
}
