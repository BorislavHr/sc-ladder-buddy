// The scout card: what a ladder opponent's public history says about the game that is loading, for this matchup and this
// map. Pure functions over the match history (races, maps and results, kept all season) and the facts read from replays
// (their length; ladder replays are deleted after 30 days). scout-service.ts does the fetching and the timing.
import type { RankedHistoryMatch } from "../starcraft/api.js";
import type { LiveAccount, LiveProfile } from "./live-tracker.js";
import { mapKey } from "./map-title.js";
import { raceLetter, type RaceLetter, type ReplayFacts } from "./replay-facts.js";

const lower = (value: unknown) => String(value ?? "").toLocaleLowerCase();
type Loose = Record<string, unknown>;
const record = (value: unknown): Loose | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : null);

export type Outcome = "win" | "loss" | null;
export type Side = { name: string; race: RaceLetter | null; outcome: Outcome };
const outcomeOf = (value: unknown): Outcome => ({ win: "win", loss: "loss", disconnect: "loss" } as Record<string, Outcome>)[lower(value)] ?? null;

/** Both players of a match. A history row can list only one of them, but its game result still holds both. */
export function matchSides(match: RankedHistoryMatch): Side[] {
  const sides = new Map<string, Side>();
  const rows = record(match.raw)?.players;
  for (const wrapper of Array.isArray(rows) ? rows : []) {
    const player = record(Object.values(record(wrapper) ?? {})[0]);
    for (const [name, value] of Object.entries(record(player?.game_result) ?? {})) {
      const result = record(value), attributes = record(result?.attributes);
      if (!name || !result || attributes?.type === "none") continue;
      sides.set(lower(name), { name, race: raceLetter(attributes?.race), outcome: outcomeOf(result.result) });
    }
  }
  for (const player of match.players) {
    if (!sides.has(lower(player.name))) sides.set(lower(player.name), { name: player.name, race: raceLetter(player.race), outcome: outcomeOf(player.result) });
  }
  return [...sides.values()];
}

export type HistoryGame = { matchId: string; season: number; offset: number; /** The ID whose history it is from; the same name can be on several servers. */ account: string; gateway: number; map: string; them: Side; foe: Side };

/** The match from the side of whoever owns one of `names`; null when it is not one of theirs against one other player. */
export function historyGame(match: RankedHistoryMatch, names: Set<string>, at: { season: number; offset: number; account: string; gateway: number }): HistoryGame | null {
  const sides = matchSides(match);
  if (sides.length !== 2) return null;
  const them = sides.find((side) => lower(side.name) === lower(at.account)) ?? sides.find((side) => names.has(lower(side.name)));
  const foe = sides.find((side) => side !== them);
  return them && foe ? { matchId: match.matchId, ...at, map: match.mapTitle ?? "", them, foe } : null;
}

/** SC:R counts `limit` in player rows, two per match. */
export const PAGE_ROWS = 100;
const MAX_ROWS_PER_ID = 600, MAX_PAGES = 40;
export type PageJob = { toon: string; gateway: number; season: number; offset: number };
/** The history pages to read: this season before last, newest pages first, the IDs played most this week first. */
export function pageJobs(profile: LiveProfile, playing: { name: string; gateway: number }): PageJob[] {
  if (!profile.season) return [];
  const season = profile.season, jobs: Array<PageJob & { order: number }> = [];
  const isPlaying = (a: LiveAccount) => lower(a.toon) === lower(playing.name) && a.gateway === playing.gateway;
  const accounts = [...profile.accounts].sort((a, b) => Number(isPlaying(b)) - Number(isPlaying(a)) || b.gamesLastWeek - a.gamesLastWeek);
  accounts.forEach((account, order) => {
    for (const [at, stats] of [[season, account.current], [season - 1, account.previous]] as const) {
      const games = stats ? stats.wins + stats.losses : at === season && isPlaying(account) ? 1 : 0;
      for (let offset = 0; offset < Math.min(games * 2, MAX_ROWS_PER_ID); offset += PAGE_ROWS) jobs.push({ toon: account.toon, gateway: account.gateway, season: at, offset, order });
    }
  });
  return jobs.sort((a, b) => b.season - a.season || a.offset - b.offset || a.order - b.order).slice(0, MAX_PAGES).map(({ order: _order, ...job }) => job);
}

export type RaceShares = Record<RaceLetter, number>;
export function raceCounts(sides: Iterable<Side>): RaceShares {
  const counts: RaceShares = { P: 0, T: 0, Z: 0 };
  for (const side of sides) if (side.race) counts[side.race] += 1;
  return counts;
}
const mainRace = (counts: RaceShares): RaceLetter | null => {
  const [race, games] = (Object.entries(counts) as Array<[RaceLetter, number]>).sort((a, b) => b[1] - a[1])[0];
  return games ? race : null;
};

export type Matchup = { them: RaceLetter | null; me: RaceLetter | null; /** Told by the loading screen, not guessed from past games. */ confirmed: boolean };
/**
 * Who plays which race. The loading screen plays one video per race, so it tells the races but not whose they are: one
 * race is a mirror, and two are given to the players by what each usually plays on that ID. With Random and a race, either of
 * you can be the one who plays Random.
 */
export function resolveMatchup(races: string[], settled: boolean, theirs: RaceShares, mine: RaceShares): Matchup {
  const guess: Matchup = { them: mainRace(theirs), me: mainRace(mine), confirmed: false };
  const seen = [...new Set(races)];
  const share = (counts: RaceShares, race: RaceLetter) => (counts[race] + 0.5) / (counts.P + counts.T + counts.Z + 1.5);
  if (seen.includes("random")) {
    const other = seen.map(raceLetter).find((race) => race);
    if (!other) return { them: null, me: settled ? null : guess.me, confirmed: false };
    // Who plays Random has played all races; the other one usually plays the race that is shown.
    const spread = (counts: RaceShares) => 1 - Math.max(share(counts, "P"), share(counts, "T"), share(counts, "Z"));
    const theyAre = share(mine, other) * spread(theirs), iAm = share(theirs, other) * spread(mine);
    if (iAm >= 3 * theyAre) return { them: other, me: null, confirmed: true };
    return { them: null, me: theyAre >= 3 * iAm ? other : null, confirmed: false };
  }
  const letters = seen.map(raceLetter).filter((race): race is RaceLetter => race !== null);
  if (letters.length === 1 && settled) return { them: letters[0], me: letters[0], confirmed: true };
  if (letters.length !== 2) return guess;
  const [a, b] = letters;
  const ab = share(theirs, a) * share(mine, b), ba = share(theirs, b) * share(mine, a);
  const [them, me] = ab >= ba ? [a, b] : [b, a];
  return { them, me, confirmed: Math.max(ab, ba) >= 3 * Math.min(ab, ba) };
}

/** "ZvP"; null when a race is not known. */
export const matchupKey = (game: HistoryGame): string | null => (game.them.race && game.foe.race ? `${game.them.race}v${game.foe.race}` : null);

export type Tally = { wins: number; losses: number };
const tally = (outcomes: Iterable<Outcome>): Tally => {
  const total = { wins: 0, losses: 0 };
  for (const outcome of outcomes) if (outcome === "win") total.wins += 1; else if (outcome === "loss") total.losses += 1;
  return total;
};

/** Read from a replay and kept: its facts and when it was played (ms). */
export type ScoutedGame = ReplayFacts & { playedAt: number };
/** A game that ended this soon without a win was left, not played. */
export const DODGE_SECONDS = 120;
export const REPLAY_DAYS = 30;
const DAY = 86_400_000;

export type ScoutCard = {
  matchup: Matchup;
  map: string | null;
  history: { games: number; matchup: Tally | null; map: Tally | null };
  /** Your ladder games against any of their IDs, with any of yours. */
  you: { all: Tally; matchup: Tally; map: Tally; names: string[] } | null;
  /** Set when they are not playing the race they usually play. */
  offRace: { usual: RaceLetter; share: number; games: number } | null;
  dodge: { dodged: number; games: number } | null;
  /** The same in their other matchups, highest rate first: people who leave mirrors have a lower rank than their play. */
  dodgeElsewhere: Array<{ them: RaceLetter; foe: RaceLetter; dodged: number; games: number }>;
  /** Games that were played, by length, in this matchup. */
  length: { early: Tally; mid: Tally; late: Tally; leans: "early" | "late" | null } | null;
};

/** Fewer games than this in another matchup say nothing about dodging it. */
const OTHER_MATCHUP_GAMES = 5;

const rate = (t: Tally) => t.wins / Math.max(1, t.wins + t.losses);
const LEAN_GAMES = 4, LEAN_GAP = 0.25;

/** The card from what is known so far; it is drawn again as more arrives. */
export function scoutCard(input: { history: HistoryGame[]; scouted: ReadonlyMap<string, ScoutedGame>; matchup: Matchup; map: string | null; myNames: Set<string>; now: number }): ScoutCard {
  const { history, scouted, matchup, map, now } = input;
  const inMatchup = (game: HistoryGame) => (!matchup.them || game.them.race === matchup.them) && (!matchup.me || game.foe.race === matchup.me);
  const onMap = (game: HistoryGame) => map !== null && mapKey(game.map) === mapKey(map);
  const outcomes = (games: HistoryGame[]) => tally(games.map((g) => g.them.outcome));
  const flip = (t: Tally): Tally => ({ wins: t.losses, losses: t.wins });
  const games = history.filter(inMatchup), meetings = history.filter((g) => input.myNames.has(lower(g.foe.name)));
  const races = raceCounts(history.map((g) => g.them)), played = races.P + races.T + races.Z, usual = mainRace(races);
  const read = (list: HistoryGame[]) => list.flatMap((game) => {
    const replay = scouted.get(game.matchId);
    return replay?.players.some((name) => lower(name) === lower(game.them.name)) ? [{ game, replay }] : [];
  });
  type Read = ReturnType<typeof read>[number];
  const isRecent = (r: Read) => now - r.replay.playedAt <= REPLAY_DAYS * DAY;
  const recent = read(games).filter(isRecent);
  const left = (r: Read) => r.replay.seconds < DODGE_SECONDS;
  const dodges = (list: Read[]) => ({ dodged: list.filter((r) => left(r) && r.game.them.outcome !== "win").length, games: list.length });
  const others = new Map<string, Read[]>();
  for (const r of read(history.filter((g) => !inMatchup(g))).filter(isRecent)) {
    const key = matchupKey(r.game);
    if (key) others.set(key, [...(others.get(key) ?? []), r]);
  }
  const real = recent.filter((r) => !left(r));
  const band = (from: number, to: number) => tally(real.filter((r) => r.replay.seconds >= from && r.replay.seconds < to).map((r) => r.game.them.outcome));
  const early = band(0, 480), mid = band(480, 900), late = band(900, Infinity), gap = rate(early) - rate(late);
  const enough = early.wins + early.losses >= LEAN_GAMES && late.wins + late.losses >= LEAN_GAMES;
  return {
    matchup, map,
    history: { games: history.length, matchup: history.length ? outcomes(games) : null, map: history.length && map !== null ? outcomes(games.filter(onMap)) : null },
    you: meetings.length ? { all: flip(outcomes(meetings)), matchup: flip(outcomes(meetings.filter(inMatchup))), map: flip(outcomes(meetings.filter((g) => inMatchup(g) && onMap(g)))), names: [...new Set(meetings.map((g) => g.them.name))] } : null,
    offRace: matchup.confirmed && matchup.them && usual && usual !== matchup.them && played >= 10 && races[usual] / played >= 0.6 ? { usual, share: races[usual] / played, games: played } : null,
    dodge: recent.length ? dodges(recent) : null,
    dodgeElsewhere: [...others.values()].filter((list) => list.length >= OTHER_MATCHUP_GAMES)
      .map((list) => ({ them: list[0].game.them.race!, foe: list[0].game.foe.race!, ...dodges(list) }))
      .sort((a, b) => b.dodged / b.games - a.dodged / a.games || b.games - a.games),
    length: real.length ? { early, mid, late, leans: enough && Math.abs(gap) >= LEAN_GAP ? (gap > 0 ? "early" : "late") : null } : null,
  };
}
