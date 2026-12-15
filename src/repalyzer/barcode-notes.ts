// Who was behind each barcode you met, in barcodes.json in this app's data folder. A replay only has the barcode, so the
// Repalyzer reads this file and shows the name on the replay of that game.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isBarcode } from "../known-players/store.js";
import type { LivePlayer } from "../live/live-service.js";

const MAX_GAMES = 5_000, MAX_IDS = 20;
/** at: when the loading screen opened; ids: their IDs that are not barcodes, best rank first. */
type Note = { at: number; name: string; gateway: number; battleTag: string | null; ids: string[] };

export class BarcodeNotes {
  private notes: Note[] = [];
  constructor(private readonly file: string) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { games?: unknown };
      if (Array.isArray(saved.games)) this.notes = saved.games.filter((note): note is Note => typeof note?.at === "number" && typeof note?.name === "string");
    } catch { /* none yet */ }
  }

  /** Notes this opponent, once per game; someone without a barcode, or of whom nothing is known, is not noted. */
  add(at: number, { name, gateway, profile }: LivePlayer): void {
    if (!isBarcode(name) || !profile || this.notes.some((note) => note.at === at && note.name === name)) return;
    const ids = [...new Set(profile.accounts.map((account) => account.toon).filter((toon) => !isBarcode(toon)))].slice(0, MAX_IDS);
    if (!profile.battleTag && !ids.length) return;
    this.notes = [...this.notes, { at, name, gateway, battleTag: profile.battleTag ?? null, ids }].slice(-MAX_GAMES);
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, `${JSON.stringify({ schemaVersion: 1, games: this.notes })}\n`, "utf8");
      renameSync(`${this.file}.tmp`, this.file);
    } catch (error) { console.warn("[repalyzer] the barcode could not be noted:", error); }
  }
}
