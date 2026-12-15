// The picture of the map that is loading. SC:R's loading screen asks the game for it by the MD5 of the map file, and the
// answer (a BMP of about 800 KB) lands in the browser cache at once. The game itself gives it only while that map loads,
// so it is read from the cache.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CacheEntry } from "./blockfile.js";
import { parseLiveKey } from "./live-tracker.js";

const MAX_PICTURE_BYTES = 4 * 1024 * 1024;

/** A whole BMP file: its header tells its own length. The game can also answer "Not Found", and a file can be half written. */
export function isWholeBmp(bytes: Buffer): boolean {
  return bytes.length > 54 && bytes.toString("latin1", 0, 2) === "BM" && bytes.readUInt32LE(2) === bytes.length;
}

/** The newest whole picture of this map in the cache, from any session: the MD5 makes sure it is the same map. */
export async function readMapPicture(folder: string, entries: CacheEntry[], hash: string): Promise<Buffer | null> {
  const wanted = hash.toLowerCase();
  const saved = entries.filter((entry) => {
    if (!entry.body || entry.body.size <= 0 || entry.body.size > MAX_PICTURE_BYTES) return false;
    const key = parseLiveKey(entry.key);
    return key?.kind === "map" && key.hash === wanted;
  }).sort((a, b) => b.createdAt - a.createdAt);
  for (const { body } of saved) {
    try {
      const bytes = await readFile(path.join(folder, body!.file));
      if (bytes.length === body!.size && isWholeBmp(bytes)) return bytes;
    } catch { /* cleaned up or busy: an older one */ }
  }
  return null;
}
