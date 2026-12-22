// What the app remembers between starts, in settings.json in its data folder.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** How large everything in the window is, in percent. */
export const TEXT_SIZES = [100, 115, 130, 150];

export type Settings = {
  /** Watching for ladder games: on unless you turned it off. */
  tracking: boolean;
  /** Your IDs ("gateway|name", lower case): marked with This is me, or learned from two games in a row. */
  self: string[];
  /** The Known Player that is you, by id. */
  knownMe: string | null;
  /** Every ID of both players of the last game, to learn which account is yours. */
  previousPlayers: string[];
  /** The question who you are, asked at the first start, was answered or put off. */
  setupDone: boolean;
  /** A beep when the first information about an opponent is there. */
  sound: boolean;
  /** Start with Windows, wait without a window, and open when StarCraft starts. */
  openWithStarCraft: boolean;
  /** Offer to open your games in the Repalyzer, and note for it who was behind a barcode. */
  repalyzer: boolean;
  /** Keep the Known Players the same as the Repalyzer's. */
  syncPlayers: boolean;
  /** One of TEXT_SIZES. */
  textSize: number;
  window?: unknown;
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export class SettingsFile {
  readonly value: Settings;
  constructor(private readonly file: string) {
    let saved: Partial<Settings> = {};
    try { saved = (JSON.parse(readFileSync(file, "utf8")) ?? {}) as Partial<Settings>; } catch (error) {
      // No file is the first start. A damaged one is kept as settings.corrupt.json, as the next change writes over it.
      if (existsSync(file)) {
        console.warn("[settings] could not be read, so the defaults are used:", error);
        try { copyFileSync(file, path.join(path.dirname(file), "settings.corrupt.json")); } catch { /* only a copy */ }
      }
    }
    this.value = { tracking: saved.tracking !== false, self: strings(saved.self), knownMe: typeof saved.knownMe === "string" ? saved.knownMe : null,
      previousPlayers: strings(saved.previousPlayers), setupDone: saved.setupDone === true,
      sound: saved.sound !== false, openWithStarCraft: saved.openWithStarCraft === true,
      repalyzer: saved.repalyzer !== false, syncPlayers: saved.syncPlayers === true,
      textSize: TEXT_SIZES.includes(saved.textSize!) ? saved.textSize! : 100, window: saved.window };
  }

  save(changes: Partial<Settings>): void {
    Object.assign(this.value, changes);
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, `${JSON.stringify(this.value, null, 2)}\n`, "utf8");
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) { console.warn("[settings] could not be saved:", error); }
  }
}
