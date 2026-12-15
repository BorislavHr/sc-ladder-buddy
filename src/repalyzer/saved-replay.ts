// Finds the replay that StarCraft saved of the game on the card: in its AutoSave folder, or else LastReplay.rep. The file's own
// start time tells that it is that game: measured 11 to 24 seconds after the loading screen opened.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { readScrepJson } from "../replays/screp.js";

const START_BEFORE_MS = 2_000, START_AFTER_MS = 45_000;

async function replayStart(file: string): Promise<number | null> {
  const start = Date.parse(String((await readScrepJson(await readFile(file)) as { Header?: { StartTime?: unknown } } | null)?.Header?.StartTime ?? ""));
  return Number.isFinite(start) ? start : null;
}

export class SavedReplays {
  /** When each file that was looked at was started, as long as the file stays the same. */
  private readonly starts = new Map<string, number | null>();

  /** folder: StarCraft's Maps\Replays. */
  constructor(private readonly folder: string, private readonly startOf = replayStart) {}

  async find(loadedAt: number): Promise<string | null> {
    const autoSave = path.join(this.folder, "AutoSave");
    // One folder per day, named by date; a game can be saved after midnight.
    const days = (await readdir(autoSave).catch(() => [] as string[])).filter((name) => /^\d{8}$/.test(name)).sort().slice(-2);
    const files = (await Promise.all(days.map(async (day) => (await readdir(path.join(autoSave, day)).catch(() => [] as string[])).map((name) => path.join(autoSave, day, name))))).flat();
    for (const file of [...files.filter((name) => /\.rep$/i.test(name)), path.join(this.folder, "LastReplay.rep")]) {
      const info = await stat(file).catch(() => null);
      if (!info || info.mtimeMs < loadedAt) continue;
      const key = `${file}|${info.mtimeMs}|${info.size}`;
      // One that cannot be read may still be being written, so it is tried again the next time.
      let start = this.starts.get(key);
      if (start === undefined) { try { start = await this.startOf(file); this.starts.set(key, start); } catch { continue; } }
      if (start !== null && start - loadedAt >= -START_BEFORE_MS && start - loadedAt <= START_AFTER_MS) return file;
    }
    return null;
  }
}
