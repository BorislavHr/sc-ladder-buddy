// Builds the scout card for the game that is loading, in stages: the match history of every ID first (records), then
// the replays of the matchup, newest first (dodges and game lengths), then also some of each
// other matchup (dodges). It works while a game is being played, so it is held back: the first replays come quickly, the rest two at a time, one is parsed at a time at low priority, nothing is
// kept but a short record per game, and it stops when another game starts.
import type { RankedHistoryMatch } from "../starcraft/api.js";
import type { LiveProfile } from "./live-tracker.js";
import type { ReplayFacts } from "./replay-facts.js";
import { historyGame, matchupKey, pageJobs, PAGE_ROWS, raceCounts, REPLAY_DAYS, resolveMatchup, scoutCard, type HistoryGame, type Matchup, type ScoutCard, type ScoutedGame } from "./scout.js";

const DAY = 86_400_000;
const HISTORY_PARALLEL = 8;
/** Replays fetched quickly, while the game loads; the rest follow gently. */
const QUICK_REPLAYS = 16, QUICK_PARALLEL = 6, GENTLE_PARALLEL = 2;
/** The most replay lookups for one opponent. */
const MAX_LOOKUPS = 150;
/** Replays read of each other matchup, for how often they dodge it, when they have played it this often. */
const OTHER_REPLAYS = 20, OTHER_MIN_GAMES = 5;
/** Pages of the history that fail are asked for once more after this; when nothing came at all, the whole scout starts again later. */
const RETRY_PAGES_MS = 1_500, RESTART_MS = 15_000, MAX_STARTS = 5;

export type ScoutRequest = { gameId: string; name: string; gateway: number; profile: LiveProfile; me: { name: string; gateway: number; profile: LiveProfile } };
export type ScoutSignals = { mapHash: string | null; races: string[]; racesSettled: boolean };
export type ScoutDependencies = {
  history: (toon: string, gateway: number, season: number, offset: number, limit: number) => Promise<RankedHistoryMatch[]>;
  /** The uploads of one match: when it was played (seconds since 1970) and where its replay is. */
  uploads: (matchId: string) => Promise<Array<{ createTime?: number; url?: string; md5?: string }>>;
  download: (url: string, md5?: string) => Promise<Uint8Array>;
  facts: (bytes: Uint8Array) => Promise<ReplayFacts | null>;
  mapTitle: (hash: string) => Promise<string | null>;
  store: { get(matchId: string): ScoutedGame | null; save(games: Iterable<[string, ScoutedGame]>): void } | null;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
};
export type ScoutStatus = ScoutCard & {
  state: "history" | "replays" | "done" | "error";
  error?: string;
  /** After an error: it will be tried again. */
  retrying: boolean;
  /** Pages of their history and replays that could not be read: the numbers are then incomplete. */
  missing: { history: number; replays: number };
  /** Replays read so far, and how many there are to look at. */
  progress: { read: number; left: number };
};

const lower = (value: string) => value.toLocaleLowerCase();
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });
/** Why something failed, for the log: never the answer itself, which can hold players' names. */
function reason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return /HTTP \d{3}/.exec(text)?.[0] ?? (error instanceof Error && error.name === "StarCraftApiError" ? "StarCraft did not answer" : text.split(":")[0].slice(0, 120));
}

async function pool<T>(items: T[], parallel: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}

/** One opponent in one game. */
class Scout {
  private history = new Map<string, HistoryGame>();
  private readonly scouted = new Map<string, ScoutedGame>();
  private readonly fresh = new Map<string, ScoutedGame>();
  private readonly tried = new Set<string>();
  /** Replays that could not be read. The first time they are tried again. */
  private readonly failed = new Set<string>();
  /** Per ID and season: past this page the replays are older than StarCraft keeps them. */
  private readonly lastPage = new Map<string, number>();
  /** Per page: how many replays were too old, and how many were not. */
  private readonly ages = new Map<string, { old: number; kept: number }>();
  private mine: HistoryGame[] = [];
  private map: string | null = null;
  private mapFor: string | null = null;
  private signals: ScoutSignals = { mapHash: null, races: [], racesSettled: false };
  private state: ScoutStatus["state"] = "history";
  private error: string | undefined;
  private retrying = false;
  private missingPages = 0;
  private lastFailure: unknown;
  private left = 0;
  private lookups = 0;
  private stopped = false;
  private wake: (() => void) | null = null;
  private parsing: Promise<unknown> = Promise.resolve();
  private readonly myNames: Set<string>;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(readonly request: ScoutRequest, private readonly deps: ScoutDependencies) {
    this.now = deps.now ?? Date.now;
    this.wait = deps.wait ?? pause;
    this.myNames = new Set([lower(request.me.name)]);
    this.learnMe(request.me);
  }

  /** Your other IDs, also when your profile comes later than theirs. */
  learnMe(me: ScoutRequest["me"]): void { for (const account of me.profile.accounts) this.myNames.add(lower(account.toon)); }

  signal(signals: ScoutSignals): void {
    this.signals = signals;
    if (signals.mapHash && signals.mapHash !== this.mapFor) {
      this.mapFor = signals.mapHash;
      void this.deps.mapTitle(signals.mapHash).then((title) => { this.map = title; }, () => {});
    }
    this.wake?.();
  }

  stop(): void { this.stopped = true; this.wake?.(); }

  private matchup(): Matchup {
    const { name, gateway } = this.request;
    const all = [...this.history.values()], here = all.filter((g) => lower(g.account) === lower(name) && g.gateway === gateway);
    const total = (counts: ReturnType<typeof raceCounts>) => counts.P + counts.T + counts.Z;
    // What they play on this ID; with few games on it, what they play on any.
    const own = raceCounts(here.map((g) => g.them)), theirs = total(own) >= 5 ? own : raceCounts(all.map((g) => g.them));
    return resolveMatchup(this.signals.races, this.signals.racesSettled, theirs, raceCounts(this.mine.map((g) => g.them)));
  }

  status(): ScoutStatus {
    const matchup = this.matchup();
    return {
      ...scoutCard({ history: [...this.history.values()], scouted: this.scouted, matchup, map: this.map, myNames: this.myNames, now: this.now() }),
      state: this.state, ...(this.error ? { error: this.error } : {}), retrying: this.retrying, missing: { history: this.missingPages, replays: this.failed.size }, progress: { read: this.scouted.size, left: this.left },
    };
  }

  async run(): Promise<void> {
    for (let start = 1; !this.stopped; start += 1) {
      try {
        await this.readHistory();
        if (this.stopped) return;
        this.state = "replays"; this.error = undefined; this.retrying = false;
        await this.readReplays();
        this.state = "done";
      } catch (error) {
        this.state = "error";
        this.error = error instanceof Error ? error.message : String(error);
        this.lastFailure = error;
        this.retrying = start < MAX_STARTS;
      } finally {
        this.left = 0;
        this.save();
      }
      if (!this.stopped && (this.missingPages || this.failed.size)) console.warn(`[scout] could not be read: ${this.missingPages} history pages, ${this.failed.size} replays (${reason(this.lastFailure)})`);
      if (!this.retrying) return;
      await this.wait(RESTART_MS);
    }
  }

  private save(): void {
    if (!this.fresh.size || !this.deps.store) return;
    try { this.deps.store.save(this.fresh); this.fresh.clear(); } catch (error) { console.warn("[scout] scouted games could not be saved", error); }
  }

  private async readHistory(): Promise<void> {
    const { name, gateway, profile, me } = this.request;
    const names = new Set([name, ...profile.accounts.map((a) => a.toon)].map(lower));
    const jobs = pageJobs(profile, { name, gateway }).map((job) => ({ ...job, mine: false }));
    // One page of yours, for the race you usually play on this ID.
    if (me.profile.season) jobs.splice(1, 0, { toon: me.name, gateway: me.gateway, season: me.profile.season, offset: 0, mine: true });
    this.mine = [];
    let failed: typeof jobs = [];
    const read = (list: typeof jobs) => pool(list, HISTORY_PARALLEL, async (job) => {
      if (this.stopped) return;
      try {
        const at = { season: job.season, offset: job.offset, account: job.toon, gateway: job.gateway };
        const matches = await this.deps.history(job.toon, job.gateway, job.season, job.offset, PAGE_ROWS);
        for (const match of matches) {
          const game = historyGame(match, job.mine ? this.myNames : names, at);
          if (!game) continue;
          if (job.mine) this.mine.push(game);
          else if (!this.history.has(game.matchId)) this.history.set(game.matchId, game);
        }
      } catch (error) { failed.push(job); this.lastFailure = error; }
    });
    await read(jobs);
    if (failed.length && !this.stopped) {
      const again = failed;
      failed = [];
      await this.wait(RETRY_PAGES_MS);
      await read(again);
    }
    this.missingPages = failed.filter((job) => !job.mine).length;
    // Pages arrive in any order: back to newest first, the IDs they play most first.
    const place = (at: { season: number; offset: number; gateway: number }, toon: string) => `${at.season}|${at.offset}|${at.gateway}|${toon}`;
    const order = new Map(jobs.map((job, i) => [place(job, job.toon), i]));
    this.history = new Map([...this.history].sort(([, a], [, b]) => order.get(place(a, a.account))! - order.get(place(b, b.account))!));
    if (this.missingPages && !this.history.size) throw this.lastFailure;
    for (const id of this.history.keys()) {
      const saved = this.deps.store?.get(id);
      if (saved) this.scouted.set(id, saved);
    }
  }

  /** Games of the matchup not looked at yet, newest first. */
  private candidates(matchup: Matchup): HistoryGame[] {
    const games = [...this.history.values()].filter((g) => this.isUnread(g) && this.isIn(matchup, g));
    const rank = (g: HistoryGame) => (this.request.profile.season! - g.season) * 100_000 + g.offset;
    return games.sort((a, b) => rank(a) - rank(b));
  }

  private isUnread(g: HistoryGame): boolean { return !this.tried.has(g.matchId) && !this.scouted.has(g.matchId) && !this.isExpired(g); }
  private isIn(matchup: Matchup, g: HistoryGame): boolean { return (!matchup.them || g.them.race === matchup.them) && (!matchup.me || g.foe.race === matchup.me); }

  /** The newest games of their other matchups, taking turns, until each has enough replays for a dodge rate. */
  private otherCandidates(matchup: Matchup): HistoryGame[] {
    const groups = new Map<string, HistoryGame[]>();
    for (const game of this.history.values()) {
      const key = this.isIn(matchup, game) ? null : matchupKey(game);
      if (key) groups.set(key, [...(groups.get(key) ?? []), game]);
    }
    const lists = [...groups.values()].filter((games) => games.length >= OTHER_MIN_GAMES).map((games) => {
      const known = games.filter((g) => this.now() - (this.scouted.get(g.matchId)?.playedAt ?? 0) <= REPLAY_DAYS * DAY).length;
      const age = (g: HistoryGame) => (this.request.profile.season! - g.season) * 100_000 + g.offset;
      return games.filter((g) => this.isUnread(g)).sort((a, b) => age(a) - age(b)).slice(0, Math.max(0, OTHER_REPLAYS - known));
    });
    return Array.from({ length: OTHER_REPLAYS }, (_, i) => lists.flatMap((list) => list.slice(i, i + 1))).flat();
  }

  /** One ID's season. With the server: people use the same name on several, and play on one of them. */
  private seasonKey(game: HistoryGame): string { return `${game.gateway}|${game.account}|${game.season}`; }
  private isExpired(game: HistoryGame): boolean {
    const key = this.seasonKey(game), last = this.lastPage.get(key);
    if (last === undefined || game.offset < last) return false;
    const page = this.ages.get(`${key}|${game.offset}`);
    return game.offset > last || Boolean(page && page.old >= 5 && page.kept === 0);
  }
  private noteAge(game: HistoryGame, old: boolean): void {
    const key = this.seasonKey(game), page = this.ages.get(`${key}|${game.offset}`) ?? { old: 0, kept: 0 };
    this.ages.set(`${key}|${game.offset}`, page);
    if (!old) { page.kept += 1; return; }
    // Pages are newest first but shuffled inside, so one old replay ends the list after its page, not at once.
    page.old += 1;
    this.lastPage.set(key, Math.min(game.offset, this.lastPage.get(key) ?? Infinity));
  }

  private async readReplays(): Promise<void> {
    let quick = QUICK_REPLAYS;
    for (;;) {
      const matchup = this.matchup(), same = () => { const now = this.matchup(); return now.them === matchup.them && now.me === matchup.me; };
      const main = this.candidates(matchup), others = this.otherCandidates(matchup);
      // This matchup alone while the game loads, then one of it and one of the others in turn.
      const first = main.slice(0, quick), rest = main.slice(quick), mixed: HistoryGame[] = [];
      for (let i = 0; i < Math.max(rest.length, others.length); i += 1) mixed.push(...rest.slice(i, i + 1), ...others.slice(i, i + 1));
      const list = [...first, ...mixed].slice(0, Math.max(0, MAX_LOOKUPS - this.lookups));
      this.left = list.length;
      const isQuick = first.length > 0, batch = isQuick ? list.slice(0, first.length) : list;
      if (this.stopped) return;
      if (!batch.length) {
        // The races may still be a guess: wait for the loading screen to tell them before calling it done.
        if (matchup.confirmed || !(await this.racesMayChange())) return;
        continue;
      }
      await pool(batch, isQuick ? QUICK_PARALLEL : GENTLE_PARALLEL, async (game) => {
        if (this.stopped || !same() || this.isExpired(game)) return;
        await this.readReplay(game);
        this.left = Math.max(0, this.left - 1);
      });
      quick = same() ? 0 : QUICK_REPLAYS;
      this.save();
    }
  }

  private waited = false;
  /** Waits for the races, once and no longer than a loading screen can take; false when there is nothing more to wait for. */
  private async racesMayChange(): Promise<boolean> {
    if (this.waited) return false;
    const until = Date.now() + 20_000;
    while (!this.stopped && !this.matchup().confirmed && Date.now() < until) {
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, 2_000); timer.unref?.(); this.wake = () => { clearTimeout(timer); resolve(); }; });
      this.wake = null;
    }
    this.waited = true;
    return !this.stopped;
  }

  private async readReplay(game: HistoryGame): Promise<void> {
    this.tried.add(game.matchId);
    this.lookups += 1;
    const failedBefore = this.failed.delete(game.matchId);
    try {
      const uploads = (await this.deps.uploads(game.matchId)).filter((u) => u.url);
      const played = uploads.map((u) => Number(u.createTime) * 1000).find((ms) => ms > 1e12 && ms < 3e12);
      if (played === undefined) return;
      const old = this.now() - played > REPLAY_DAYS * DAY;
      this.noteAge(game, old);
      if (old || this.stopped) return;
      const upload = uploads[0];
      const bytes = await this.deps.download(upload.url!, upload.md5);
      // One at a time: a burst of parsing is what could make a running game stutter.
      const facts = await (this.parsing = this.parsing.catch(() => {}).then(() => (this.stopped ? null : this.deps.facts(bytes)))) as ReplayFacts | null;
      if (!facts) return;
      const scouted = { ...facts, playedAt: played };
      this.scouted.set(game.matchId, scouted);
      this.fresh.set(game.matchId, scouted);
    } catch (error) {
      // The others still count, and the card says how many are missing. Once more later: StarCraft is busy while a game loads.
      this.lastFailure = error;
      this.failed.add(game.matchId);
      if (!failedBefore) this.tried.delete(game.matchId);
    }
  }
}

/** The scouts of the current game; a new game stops the old ones. */
export class ScoutService {
  private readonly scouts = new Map<string, Scout>();
  constructor(private readonly deps: ScoutDependencies) {}

  /** The card so far; the first call for an opponent starts the work. */
  status(request: ScoutRequest, signals: ScoutSignals): ScoutStatus {
    this.stopOthers(request.gameId);
    const key = `${request.gameId}|${request.gateway}|${lower(request.name)}`;
    let scout = this.scouts.get(key);
    scout?.learnMe(request.me);
    if (!scout) {
      scout = new Scout(request, this.deps);
      this.scouts.set(key, scout);
      scout.signal(signals);
      void scout.run();
    } else scout.signal(signals);
    return scout.status();
  }

  stopOthers(gameId: string | null): void {
    for (const [key, scout] of this.scouts) if (scout.request.gameId !== gameId) { scout.stop(); this.scouts.delete(key); }
  }
}
