// Tells from SC:R's browser cache (blockfile.ts) that a ladder game is loading and who is in it, and builds
// each player's accounts from their profile. Pure functions; live-service.ts does the reading, fetching and timing.
import type { CacheEntry } from "./blockfile.js";

export type LiveKey =
  | { kind: "loading"; port: number; guid: string }
  | { kind: "profile"; port: number; name: string; gateway: number }
  /** The picture of the map being loaded, by the MD5 of the map file. */
  | { kind: "map"; port: number; hash: string }
  /** The video the loading screen plays for a player's race ("random" when they chose Random). */
  | { kind: "race"; port: number; race: string };

const LOADING_PAGE = /^(?:.*?)http:\/\/127\.0\.0\.1:(\d+)\/gamedata\/webui\/dist\/MatchmakingGameLoadingPanel\/MatchmakingGameLoadingPanel\.html\?(.*)$/;
const LOADING_PROFILE = /^(?:.*?)http:\/\/127\.0\.0\.1:(\d+)\/web-api\/v2\/aurora-profile-by-toon\/([^/?]+)\/(\d+)\?request_flags=scr_mmgameloading$/;

const MAP_PREVIEW = /^(?:.*?)http:\/\/127\.0\.0\.1:(\d+)\/map-preview\.bmp\?hash=([0-9a-f]{32})$/i;
const RACE_VIDEO = /^(?:.*?)http:\/\/127\.0\.0\.1:(\d+)\/gamedata\/webui\/dist\/lib\/images\/(?:carbot_)?(protoss|terran|zerg|random)\.webm$/i;

/** Asked for when the matchmaking screen opens, for the ID you are logged in with. */
const OWN_PROFILE = /^(?:.*?)http:\/\/127\.0\.0\.1:(\d+)\/web-api\/v2\/aurora-profile-by-toon\/([^/?]+)\/(\d+)\?request_flags=scr_mmtooninfo$/;

export type OwnId = LivePlayerRef & { port: number };
/** The IDs you were logged in with, by the matchmaking screens in the cache, last used first. */
export function ownIds(entries: CacheEntry[]): OwnId[] {
  return entries.flatMap((entry) => {
    const found = OWN_PROFILE.exec(entry.key);
    if (!found) return [];
    try { return [{ at: entry.lastUsedAt, id: { port: Number(found[1]), name: decodeURIComponent(found[2]), gateway: Number(found[3]) } }]; } catch { return []; }
  }).sort((a, b) => b.at - a.at).map(({ id }) => id);
}

/** The loading-screen page (one per game) or something it asked for; null for any other cache key. */
export function parseLiveKey(key: string): LiveKey | null {
  const page = LOADING_PAGE.exec(key);
  if (page) {
    const guid = /(?:^|&)guid=([^&]*)/.exec(page[2])?.[1] ?? "";
    return { kind: "loading", port: Number(page[1]), guid };
  }
  const map = MAP_PREVIEW.exec(key);
  if (map) return { kind: "map", port: Number(map[1]), hash: map[2].toLowerCase() };
  const race = RACE_VIDEO.exec(key);
  if (race) return { kind: "race", port: Number(race[1]), race: race[2].toLowerCase() };
  const profile = LOADING_PROFILE.exec(key);
  if (!profile) return null;
  let name: string;
  try { name = decodeURIComponent(profile[2]); } catch { return null; }
  return { kind: "profile", port: Number(profile[1]), name, gateway: Number(profile[3]) };
}

export type LivePlayerRef = { name: string; gateway: number };
export type LiveGame = {
  id: string; port: number; startedAt: number; players: LivePlayerRef[];
  /** MD5 of the map file. */
  mapHash: string | null;
  /** The races in the game, each once: one race is a mirror once racesSettled says no second one is coming. */
  races: string[]; racesSettled: boolean;
};

/** A loading page made longer ago than this is a past game, not the one starting now. */
export const FRESH_GAME_MS = 45_000;
/** Profiles the loading screen asks for land within seconds of the page; later ones belong to another screen. */
const PLAYERS_BEFORE_MS = 3_000;
const PLAYERS_AFTER_MS = 30_000;
/** The map picture is asked for with the page; a later one belongs to the game list or the next search. */
const MAP_AFTER_MS = 5_000;
/** Both race videos are asked for together, so a second race would be there this long after the first. */
const RACES_SETTLE_MS = 1_500;

/**
 * Follows the cache from one read to the next. The newest loading page is the current game: each game has its own page, made
 * when its loading screen opens. When a page was last used tells nothing, since SC:R now and then goes through its whole
 * cache and uses the pages of past games again. The players are the profiles the same SC:R session used around that time
 * (used, not made: your own is made once a session).
 */
export class LiveTracker {
  private handledAt = 0;
  private racesSeenAt = 0;
  game: LiveGame | null = null;

  /** Takes one read of the cache; returns true when a new game started or the current one gained a player. */
  update(entries: CacheEntry[], now: number): boolean {
    let changed = false;
    const keyed = entries.flatMap((entry) => {
      const key = parseLiveKey(entry.key);
      return key ? [{ entry, key }] : [];
    });
    let newest: { at: number; port: number; guid: string } | null = null;
    for (const { entry, key } of keyed) {
      if (key.kind === "loading" && (!newest || entry.createdAt > newest.at)) newest = { at: entry.createdAt, port: key.port, guid: key.guid };
    }
    if (newest && newest.at > this.handledAt) {
      this.handledAt = newest.at;
      if (now - newest.at <= FRESH_GAME_MS) {
        this.game = { id: `${newest.port}-${newest.guid}-${newest.at}`, port: newest.port, startedAt: newest.at, players: [], mapHash: null, races: [], racesSettled: false };
        this.racesSeenAt = 0;
        changed = true;
      }
    }
    const game = this.game;
    if (!game) return changed;
    for (const { entry, key } of keyed) {
      if (key.kind !== "map" && key.kind !== "race") continue;
      const after = entry.lastUsedAt - game.startedAt;
      if (key.port !== game.port || after < -500) continue;
      if (key.kind === "map" && !game.mapHash && after <= MAP_AFTER_MS) { game.mapHash = key.hash; changed = true; }
      if (key.kind === "race" && !game.racesSettled && after <= PLAYERS_AFTER_MS && !game.races.includes(key.race)) { game.races.push(key.race); this.racesSeenAt ||= now; changed = true; }
    }
    if (game.races.length && !game.racesSettled && (game.races.length > 1 || now - this.racesSeenAt >= RACES_SETTLE_MS)) { game.racesSettled = true; changed = true; }
    for (const { entry, key } of keyed) {
      if (key.kind !== "profile" || key.port !== game.port) continue;
      if (entry.lastUsedAt < game.startedAt - PLAYERS_BEFORE_MS || entry.lastUsedAt > game.startedAt + PLAYERS_AFTER_MS) continue;
      const known = game.players.some((p) => p.gateway === key.gateway && p.name.toLocaleLowerCase() === key.name.toLocaleLowerCase());
      if (known || game.players.length >= 8) continue;
      game.players.push({ name: key.name, gateway: key.gateway });
      changed = true;
    }
    return changed;
  }
}

export type LiveSeasonStats = { rating: number; peak: number; bucket: number; wins: number; losses: number };
export type LiveAccount = {
  toon: string;
  gateway: number;
  current: LiveSeasonStats | null;
  previous: LiveSeasonStats | null;
  /** The highest rating of the two seasons; 0 when neither was played. */
  best: number;
  gamesLastWeek: number;
};
export type LiveProfile = {
  battleTag?: string;
  /** The country set on the Battle.net account (ISO 3166, three letters). */
  country?: string;
  season: number | null;
  /** Rating floors of the current season's ranks (index 1 is F ... 7 is S); the last is an open top. */
  buckets: number[];
  accounts: LiveAccount[];
};

type Loose = Record<string, unknown>;
const record = (value: unknown): Loose | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Loose) : null);
const number = (value: unknown): number => { const n = Number(value); return Number.isFinite(n) ? n : 0; };

/**
 * Every ID on the player's Battle.net account with its ladder results this season and last, best first: highest peak of
 * the two seasons, then this season's games. Seasons without a game are left out (their 1500 is only a starting value).
 */
export function liveProfile(profile: unknown): LiveProfile {
  const root = record(profile) ?? {};
  const scr = record(root.scr_profile);
  const field = (name: string) => (scr && scr[name] !== undefined ? scr[name] : root[name]);
  const seasonValue = number(field("matchmaked_current_season"));
  const season = seasonValue > 0 ? seasonValue : null;
  const buckets = (Array.isArray(field("matchmaked_current_season_buckets")) ? field("matchmaked_current_season_buckets") as unknown[] : []).map(number);
  const stats = (Array.isArray(field("matchmaked_stats")) ? field("matchmaked_stats") as unknown[] : []).map(record).filter((s): s is Loose => Boolean(s));
  const toons = (Array.isArray(field("toons")) ? field("toons") as unknown[] : []).map(record).filter((t): t is Loose => Boolean(t));
  const battleTag = typeof field("battle_tag") === "string" ? String(field("battle_tag")).trim() : "";

  const country = typeof field("country_code") === "string" && /^[A-Z]{3}$/i.test(String(field("country_code"))) ? String(field("country_code")).toUpperCase() : "";

  const seasonStats = (guid: unknown, id: number | null): LiveSeasonStats | null => {
    if (id === null || guid === undefined) return null;
    const entry = stats.find((s) => String(s.toon_guid) === String(guid) && number(s.season_id) === id && number(s.game_mode_id) === 1);
    if (!entry || number(entry.wins) + number(entry.losses) <= 0) return null;
    return { rating: number(entry.rating), peak: Math.max(number(entry.highest_rating), number(entry.rating)), bucket: number(entry.bucket), wins: number(entry.wins), losses: number(entry.losses) };
  };
  const accounts = toons.map((toon) => {
    const current = seasonStats(toon.guid, season), previous = seasonStats(toon.guid, season === null ? null : season - 1);
    return {
      toon: String(toon.toon ?? ""),
      gateway: number(toon.gateway_id),
      current,
      previous,
      best: Math.max(current?.peak ?? 0, previous?.peak ?? 0),
      gamesLastWeek: number(toon.games_last_week),
    };
  }).filter((account) => account.toon);
  accounts.sort((a, b) => b.best - a.best
    || (b.current ? b.current.wins + b.current.losses : 0) - (a.current ? a.current.wins + a.current.losses : 0)
    || b.gamesLastWeek - a.gamesLastWeek
    || a.toon.localeCompare(b.toon));
  return { ...(battleTag ? { battleTag } : {}), ...(country ? { country } : {}), season, buckets, accounts };
}
