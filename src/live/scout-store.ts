// What the scout card keeps between games: for each ladder replay it read, its length, the two players' names and the
// date, about 150 bytes (3 MB at the limit). The replay itself is never kept. The oldest are removed past a fixed number, so
// the file cannot grow without end; a rematch is then shown at once.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScoutedGame } from "./scout.js";

export const MAX_SCOUTED_GAMES = 20_000;
/** 1: no builds. Earlier versions of the app kept the players' openings; those are taken out of the file, the lengths stay. */
const VERSION = 1;

export class ScoutStore {
  private readonly db: DatabaseSync;
  constructor(file: string, private readonly limit = MAX_SCOUTED_GAMES) {
    if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS scouted_games(match_id TEXT PRIMARY KEY, played_at INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID; CREATE INDEX IF NOT EXISTS scouted_games_played ON scouted_games(played_at);");
    if ((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version < VERSION) {
      // json(): without it newer SQLite versions save the list of names as one text.
      this.db.exec(`BEGIN; UPDATE scouted_games SET data=json_object('seconds', json_extract(data,'$.seconds'), 'players', json((SELECT json_group_array(json_extract(value,'$.name')) FROM json_each(data,'$.players')))); PRAGMA user_version=${VERSION}; COMMIT;`);
      // Rewrites the file, so that the old text is really gone from it.
      this.db.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
    }
  }

  get(matchId: string): ScoutedGame | null {
    const row = this.db.prepare("SELECT played_at, data FROM scouted_games WHERE match_id=?").get(matchId) as { played_at: number; data: string } | undefined;
    if (!row) return null;
    try { return { ...(JSON.parse(row.data) as Omit<ScoutedGame, "playedAt">), playedAt: row.played_at }; } catch { return null; }
  }

  /** Adds a scout's games in one write, then removes the oldest past the limit. */
  save(games: Iterable<[string, ScoutedGame]>): void {
    const add = this.db.prepare("INSERT OR REPLACE INTO scouted_games(match_id, played_at, data) VALUES(?,?,?)");
    this.db.exec("BEGIN");
    try {
      for (const [id, { playedAt, ...facts }] of games) add.run(id, Math.round(playedAt), JSON.stringify(facts));
      const extra = (this.db.prepare("SELECT count(*) n FROM scouted_games").get() as { n: number }).n - this.limit;
      if (extra > 0) this.db.prepare("DELETE FROM scouted_games WHERE match_id IN (SELECT match_id FROM scouted_games ORDER BY played_at LIMIT ?)").run(extra);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  count(): number { return (this.db.prepare("SELECT count(*) n FROM scouted_games").get() as { n: number }).n; }
  close(): void { this.db.close(); }
}
