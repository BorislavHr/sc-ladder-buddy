// The game that is loading: reads SC:R's browser cache (read-only) each time tick() is called, once a second while
// tracking is on (buddy.ts), and when a ladder game starts, fetches each player's profile from the local SC:R API once.
import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readCacheFolder, type CacheEntry } from "./blockfile.js";
import { LiveTracker, liveProfile, ownIds, type LivePlayerRef, type LiveProfile, type OwnId } from "./live-tracker.js";
import { readMapPicture } from "./map-picture.js";
import { logReason, plainReason } from "../starcraft/api.js";

export const CACHE_FOLDER_NAME = "blizzard_browser_cache";
/** Where SC:R keeps its browser cache: %TEMP%\blizzard_browser_cache (SCR_BROWSER_CACHE_DIR overrides it for tests). */
export function defaultCacheFolder(): string {
  return process.env.SCR_BROWSER_CACHE_DIR ? path.resolve(process.env.SCR_BROWSER_CACHE_DIR) : path.join(os.tmpdir(), CACHE_FOLDER_NAME);
}

export type LivePlayer = {
  name: string;
  gateway: number;
  state: "loading" | "ready" | "error";
  profile?: LiveProfile;
  error?: string;
  /** After an error: it is being asked for again. */
  retrying?: boolean;
};
export type LiveStatus = {
  cache: {
    folder: string;
    found: boolean;
    /** SC:R is connected but has written nothing to the cache this session: games will not show up. */
    stuck: boolean;
  };
  game: { id: string; startedAt: number; players: LivePlayer[]; mapHash: string | null; races: string[]; racesSettled: boolean;
    /** The ID that this session's matchmaking screen was opened with: yours. Null when it is not in the cache. */
    ownId: LivePlayerRef | null } | null;
};
/** Your account, as StarCraft knows it. */
export type OwnAccount = LivePlayerRef & { battleTag?: string; /** Every ID on the account, best first; only the one above while StarCraft does not answer. */ ids: LivePlayerRef[] };

export type LiveDependencies = {
  folder?: string;
  read?: (folder: string) => CacheEntry[];
  fetchProfile: (name: string, gateway: number) => Promise<unknown>;
  /** The port of the SC:R API the app is connected to, or null. */
  currentPort: () => number | null;
  isStarCraftRunning: () => Promise<boolean>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
};

/** How long the cache may go without this session's port before it counts as stuck. */
const STUCK_AFTER_MS = 30_000;
/** The pauses between tries for a profile: StarCraft is busiest while a game loads, and one lookup decides the whole card. */
const RETRY_PROFILE_MS = [2_000, 3_000, 5_000, 10_000, 15_000, 15_000, 30_000, 30_000, 60_000, 60_000];

export class LiveService {
  private readonly folder: string;
  private readonly read: (folder: string) => CacheEntry[];
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private own: OwnId[] = [];
  private tracker = new LiveTracker();
  private players = new Map<string, LivePlayer>();
  private found = false;
  private missingPortSince: number | null = null;
  private stuck = false;

  constructor(private readonly deps: LiveDependencies) {
    this.folder = deps.folder ?? defaultCacheFolder();
    this.read = deps.read ?? ((folder) => readCacheFolder(folder, (key) => key.includes("127.0.0.1:")));
    this.now = deps.now ?? Date.now;
    this.wait = deps.wait ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); }));
  }

  status(): LiveStatus {
    const game = this.tracker.game;
    return {
      cache: { folder: this.folder, found: this.found, stuck: this.stuck },
      game: game && {
        id: game.id,
        startedAt: game.startedAt,
        mapHash: game.mapHash, races: game.races, racesSettled: game.racesSettled,
        ownId: this.own.find((id) => id.port === game.port) ?? null,
        players: game.players.map((p) => this.players.get(playerKey(game.id, p.name, p.gateway)) ?? { ...p, state: "loading" as const }),
      },
    };
  }

  /** One read of the cache. */
  tick(): void {
    const now = this.now();
    let entries: CacheEntry[] = [];
    this.found = existsSync(this.folder);
    if (this.found) {
      try { entries = this.read(this.folder); } catch { entries = []; }
    }
    this.own = ownIds(entries);
    const port = this.deps.currentPort();
    if (this.found && port && !entries.some((e) => e.key.includes(`127.0.0.1:${port}/`))) {
      this.missingPortSince ??= now;
      this.stuck = now - this.missingPortSince >= STUCK_AFTER_MS;
    } else {
      this.missingPortSince = null;
      this.stuck = false;
    }
    if (!this.tracker.update(entries, now)) return;
    const game = this.tracker.game;
    if (!game) return;
    for (const key of [...this.players.keys()]) if (!key.startsWith(`${game.id}\n`)) this.players.delete(key);
    for (const player of game.players) {
      const key = playerKey(game.id, player.name, player.gateway);
      if (this.players.has(key)) continue;
      const entry: LivePlayer = { ...player, state: "loading" };
      this.players.set(key, entry);
      void this.load(entry);
    }
  }

  /** The picture of the map with this MD5, as a BMP file; null while the game has not saved it. */
  async mapPicture(hash: string): Promise<Buffer | null> {
    let entries: CacheEntry[];
    try { entries = this.read(this.folder); } catch { return null; }
    return readMapPicture(this.folder, entries, hash);
  }

  /** Who is logged in to StarCraft, by this session's matchmaking screen, or else the last one in the cache. */
  async ownAccount(): Promise<OwnAccount | null> {
    let own: OwnId[];
    try { own = ownIds(this.read(this.folder)); } catch { return null; }
    const port = this.deps.currentPort(), found = own.find((id) => id.port === port) ?? own[0];
    if (!found) return null;
    const { name, gateway } = found;
    try {
      const { battleTag, accounts } = liveProfile(await this.deps.fetchProfile(name, gateway));
      if (accounts.length) return { name, gateway, ...(battleTag ? { battleTag } : {}), ids: accounts.map((a) => ({ name: a.toon, gateway: a.gateway })) };
    } catch { /* not connected: the ID alone */ }
    return { name, gateway, ids: [{ name, gateway }] };
  }

  /** Is this player still on the card? */
  private isShown(entry: LivePlayer): boolean { for (const player of this.players.values()) if (player === entry) return true; return false; }

  private async load(entry: LivePlayer, attempt = 1): Promise<void> {
    try {
      entry.profile = liveProfile(await this.deps.fetchProfile(entry.name, entry.gateway));
      entry.state = "ready";
      delete entry.error; delete entry.retrying;
    } catch (error) {
      const pause = RETRY_PROFILE_MS[attempt - 1];
      // The first failure is not shown: the second try is there in a moment.
      if (attempt > 1) {
        entry.state = "error";
        entry.error = plainReason(error);
        entry.retrying = pause !== undefined;
        if (attempt === 2) console.warn(`[live] a player's profile could not be loaded; it is tried again (${logReason(error)})`);
      }
      if (pause === undefined) return;
      await this.wait(pause);
      if (this.isShown(entry)) return this.load(entry, attempt + 1);
    }
  }

  /**
   * Fixes a cache SC:R has stopped writing to: renames the folder (never deletes it) so SC:R makes a new one at its next
   * start. Only while SC:R is closed, since the game holds the files open.
   */
  async resetCache(): Promise<{ ok: true; renamedTo: string | null } | { ok: false; reason: "starcraft-running"; message: string }> {
    if (await this.deps.isStarCraftRunning()) {
      return { ok: false, reason: "starcraft-running", message: "Close StarCraft: Remastered first. It keeps its browser cache open while it runs." };
    }
    if (!existsSync(this.folder)) return { ok: true, renamedTo: null };
    const stamp = new Date(this.now()).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    let target = `${this.folder}.old-${stamp}`;
    for (let n = 2; existsSync(target); n += 1) target = `${this.folder}.old-${stamp}-${n}`;
    await rename(this.folder, target);
    this.tracker = new LiveTracker();
    this.players.clear();
    this.missingPortSince = null;
    this.stuck = false;
    return { ok: true, renamedTo: target };
  }
}

const playerKey = (gameId: string, name: string, gateway: number) => `${gameId}\n${gateway}\n${name.toLocaleLowerCase()}`;
