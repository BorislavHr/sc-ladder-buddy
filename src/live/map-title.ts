// The name of the map a ladder game is about to be played on. SC:R's loading screen asks for a picture of the map by the
// MD5 of the map file, and the file itself is in Documents\StarCraft\Maps\ladder. The file's name is not the map's name
// ("(4)Fighting_Spirit 1.4.scx" is "투혼 1.4" in the match history), so the title is read from inside the file: an SCX/SCM
// is an MPQ archive holding staredit\scenario.chk, whose SPRP section points into its string table.
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";

const require = createRequire(import.meta.url);
const MAX_MAP_BYTES = 32 * 1024 * 1024;
const MAX_CHK_BYTES = 16 * 1024 * 1024;

const cryptTable = (() => {
  const table = new Uint32Array(0x500);
  let seed = 0x0010_0001;
  for (let i = 0; i < 0x100; i += 1) {
    for (let j = 0, at = i; j < 5; j += 1, at += 0x100) {
      seed = (seed * 125 + 3) % 0x2aaaab;
      const high = (seed & 0xffff) << 16;
      seed = (seed * 125 + 3) % 0x2aaaab;
      table[at] = (high | (seed & 0xffff)) >>> 0;
    }
  }
  return table;
})();

function hash(name: string, type: number): number {
  let a = 0x7fed_7fed, b = 0xeeee_eeee;
  for (const ch of name.toUpperCase()) {
    const c = ch.charCodeAt(0);
    a = (cryptTable[type * 0x100 + c] ^ (a + b)) >>> 0;
    b = (c + a + b + (b << 5) + 3) >>> 0;
  }
  return a;
}

/** Decrypts whole 32-bit words; a tail shorter than one is left as it is, as Storm does. */
function decrypt(data: Buffer, key: number): Buffer {
  const out = Buffer.from(data);
  let seed = 0xeeee_eeee;
  for (let at = 0; at + 4 <= out.length; at += 4) {
    seed = (seed + cryptTable[0x400 + (key & 0xff)]) >>> 0;
    const value = (out.readUInt32LE(at) ^ (key + seed)) >>> 0;
    key = (((~key << 21) + 0x1111_1111) | (key >>> 11)) >>> 0;
    seed = (value + seed + (seed << 5) + 3) >>> 0;
    out.writeUInt32LE(value, at);
  }
  return out;
}

type Pkware = { loaded: Promise<void>; explode(bytes: Buffer): Uint8Array };

/** The bytes of one file in an MPQ archive (version 0, as StarCraft maps are); throws when it is not there or not readable. */
export async function readMpqFile(archive: Buffer, name: string): Promise<Buffer> {
  let base = 0;
  while (base + 32 <= archive.length && archive.readUInt32LE(base) !== 0x1a51_504d) base += 0x200;
  if (base + 32 > archive.length) throw new Error("Not a map archive.");
  const sectorSize = 0x200 << (archive.readUInt16LE(base + 14) & 0xf);
  const table = (position: number, count: number, key: string) => {
    const start = base + position, size = Math.min(count * 16, archive.length - start);
    if (start < 0 || size <= 0) throw new Error("The map archive is damaged.");
    return decrypt(archive.subarray(start, start + size - (size % 16)), hash(key, 3));
  };
  const hashes = table(archive.readUInt32LE(base + 16), archive.readUInt32LE(base + 24), "(hash table)");
  const blocks = table(archive.readUInt32LE(base + 20), archive.readUInt32LE(base + 28), "(block table)");
  const a = hash(name, 1), b = hash(name, 2);
  let entry = -1;
  for (let at = 0; at < hashes.length; at += 16) {
    if (hashes.readUInt32LE(at) !== a || hashes.readUInt32LE(at + 4) !== b) continue;
    const index = hashes.readUInt32LE(at + 12);
    if (index * 16 + 16 <= blocks.length) { entry = index * 16; break; }
  }
  if (entry < 0) throw new Error(`The map archive has no ${name}.`);
  const position = blocks.readUInt32LE(entry), packed = blocks.readUInt32LE(entry + 4), size = blocks.readUInt32LE(entry + 8), flags = blocks.readUInt32LE(entry + 12);
  if (size > MAX_CHK_BYTES) throw new Error("The map's scenario is too large.");
  const start = base + position, data = archive.subarray(start, Math.min(archive.length, start + packed));
  let key = 0;
  if (flags & 0x1_0000) {
    key = hash(name.split("\\").at(-1)!, 3);
    if (flags & 0x2_0000) key = ((key + position) ^ size) >>> 0;
  }
  const pkware = require("pkware-wasm") as Pkware;
  await pkware.loaded;
  const explode = (bytes: Buffer) => Buffer.from(pkware.explode(bytes));
  const unpack = (bytes: Buffer, expected: number): Buffer => {
    if (bytes.length >= expected) return bytes;
    if (flags & 0x100) return explode(bytes);
    const method = bytes[0], body = bytes.subarray(1);
    if (method === 0x02) return inflateSync(body, { maxOutputLength: sectorSize });
    if (method === 0x08) return explode(body);
    throw new Error("The map uses a compression that cannot be read.");
  };
  const compressed = Boolean(flags & 0x300), count = Math.ceil(size / sectorSize), parts: Buffer[] = [];
  let offsets: Buffer | null = null;
  if (compressed) {
    offsets = data.subarray(0, (count + 1) * 4);
    if (key) offsets = decrypt(offsets, (key - 1) >>> 0);
  }
  for (let i = 0; i < count; i += 1) {
    const from = offsets ? offsets.readUInt32LE(i * 4) : i * sectorSize;
    const to = offsets ? offsets.readUInt32LE(i * 4 + 4) : Math.min(size, from + sectorSize);
    if (to < from || to > data.length) throw new Error("The map archive is damaged.");
    let sector: Buffer = data.subarray(from, to);
    if (key) sector = decrypt(sector, (key + i) >>> 0);
    parts.push(offsets ? unpack(sector, Math.min(sectorSize, size - i * sectorSize)) : sector);
  }
  return Buffer.concat(parts);
}

/** The scenario name of a map (its SPRP string), without colour codes; null when it has none. */
export function chkTitle(chk: Buffer): string | null {
  const sections = new Map<string, Buffer>();
  for (let at = 0; at + 8 <= chk.length;) {
    const size = chk.readInt32LE(at + 4);
    if (size < 0) break;
    sections.set(chk.toString("latin1", at, at + 4), chk.subarray(at + 8, Math.min(chk.length, at + 8 + size)));
    at += 8 + size;
  }
  const properties = sections.get("SPRP"), wide = sections.get("STRx"), strings = wide ?? sections.get("STR ");
  if (!properties || properties.length < 2 || !strings) return null;
  const index = properties.readUInt16LE(0), width = wide ? 4 : 2;
  if (!index || (index + 1) * width > strings.length) return null;
  const start = wide ? strings.readUInt32LE(index * 4) : strings.readUInt16LE(index * 2);
  let end = start;
  while (end < strings.length && strings[end]) end += 1;
  const bytes = strings.subarray(start, end);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { text = new TextDecoder("euc-kr").decode(bytes); }
  return text.replace(/[\u0000-\u001f\u007f]/g, "").trim() || null;
}

export async function mapTitle(file: Buffer): Promise<string | null> {
  return chkTitle(await readMpqFile(file, "staredit\\scenario.chk"));
}

const mapKeys = new Map<string, string>();
/** Compares map names: case, spaces, colour codes and punctuation do not count. */
export function mapKey(name: string | null | undefined): string {
  const text = String(name ?? "");
  let key = mapKeys.get(text);
  if (key === undefined) {
    key = text.replace(/[\u0000-\u001f\u007f]/g, "").toLocaleLowerCase().replace(/^\(\d\)/, "").replace(/[^\p{L}\p{N}.]/gu, "");
    if (mapKeys.size > 2_000) mapKeys.clear();
    mapKeys.set(text, key);
  }
  return key;
}

/**
 * Documents\StarCraft\Maps\ladder. documents is where Windows says that folder is, as it can be moved; the usual place and
 * OneDrive's are looked in as well (SCR_LADDER_MAPS_DIR overrides them all for tests).
 */
export function ladderMapFolders(documents?: string, home = os.homedir(), oneDrive = process.env.OneDrive): string[] {
  if (process.env.SCR_LADDER_MAPS_DIR) return [path.resolve(process.env.SCR_LADDER_MAPS_DIR)];
  const folders = [...(documents ? [documents] : []), ...[home, ...(oneDrive ? [oneDrive] : [])].map((root) => path.join(root, "Documents"))];
  return [...new Set(folders.map((folder) => path.join(folder, "StarCraft", "Maps", "ladder")))];
}

/** Finds the ladder map with a given MD5. Files are read again only when they change. */
export class LadderMaps {
  private readonly known = new Map<string, { stamp: string; md5: string; title: string }>();
  constructor(private readonly folders = ladderMapFolders()) {}

  async titleOf(md5: string): Promise<string | null> {
    for (const folder of this.folders) {
      let names: string[];
      try { names = await readdir(folder); } catch { continue; }
      for (const name of names) {
        if (!/\.sc[mx]$/i.test(name)) continue;
        const file = path.join(folder, name);
        try {
          const info = await stat(file);
          if (info.size > MAX_MAP_BYTES) continue;
          const stamp = `${info.size}|${info.mtimeMs}`;
          let entry = this.known.get(file);
          if (entry?.stamp !== stamp) {
            const bytes = await readFile(file);
            // A map whose inside cannot be read still has its file name.
            const title = (await mapTitle(bytes).catch(() => null)) ?? name.replace(/\.sc[mx]$/i, "").replace(/^\(\d\)/, "").replace(/_/g, " ");
            entry = { stamp, md5: createHash("md5").update(bytes).digest("hex"), title };
            this.known.set(file, entry);
          }
          if (entry.md5 === md5.toLowerCase()) return entry.title;
        } catch { /* a file being written or removed: the next one */ }
      }
    }
    return null;
  }
}
