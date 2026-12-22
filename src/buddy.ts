// The app itself, without its window: once a second it looks for a ladder game that is loading, works out which player is
// you, starts the scout on the other one, and hands the window a new state when something changed. It runs in the main
// process, so it keeps time while the window is covered or minimized.
import type { KnownPlayers } from "./known-players/known-players.js";
import { LiveService, type LivePlayer, type LiveStatus, type OwnAccount } from "./live/live-service.js";
import type { ScoutRequest, ScoutSignals, ScoutStatus } from "./live/scout-service.js";
import type { SettingsFile } from "./settings.js";
import { StarCraftApiError, type StarCraftConnectionState } from "./starcraft/api.js";

const TICK_MS = 1_000;
const RECHECK_CONNECTED_MS = 30_000, RECHECK_DISCONNECTED_MS = 5_000;
const MAX_SELF = 100;
/** How long a failed repair's message stays when the cache is not stuck. */
const REPAIR_NOTE_MS = 20_000;
/** The replay of the game on the card is looked for this often, until it is there or the game would be too long. */
const REPLAY_LOOK_MS = 5_000, REPLAY_WAIT_MS = 4 * 3_600_000;

export type PlayerRef = { name: string; gateway: number };
export type PlayerView = LivePlayer & {
  isMe: boolean;
  /** Who plays here, by the Known Players list; via is the ID on this account that tells. uncertain: only a barcode tells. */
  known: Array<{ id: string; nickname: string; note: string; via: string; uncertain?: true }>;
  /** Their other names that are not IDs on this Battle.net account. */
  alsoKnownAs: string[];
};
export type Connection = { state: "checking" | "connected" | "disconnected"; title: string; detail: string };
export type BuddyState = {
  tracking: boolean;
  connection: Connection;
  cache: LiveStatus["cache"] | null;
  repairNote: string | null;
  /** mapHash is the MD5 of the map file, by which the window asks for its picture. */
  game: { id: string; startedAt: number; mapHash: string | null; players: PlayerView[] } | null;
  scout: ScoutStatus | null;
  /** Who you are, once the app knows, with your Known Player if you have one. */
  you: { id: string; nickname: string } | { id: null; nickname: null } | null;
  /** The first start: ask who you are. */
  setup: boolean;
  /** The game whose opponent is on the card with their IDs and records: the moment to beep. */
  ready: string | null;
  options: { sound: boolean; openWithStarCraft: boolean; repalyzer: boolean; textSize: number };
  /** Newer Known Players lists came with this version. */
  newLists: boolean;
  /** The Repalyzer, the sister app that goes through your own replays. */
  repalyzer: { installed: boolean };
  /** The game on the card is over: it stays there until the next one. */
  over: boolean;
  /** StarCraft has saved its replay, for the Repalyzer. */
  replaySaved: boolean;
};
/** What the question who you are starts from: your account as StarCraft knows it, and the Known Player that is you or has one of its IDs. */
export type SetupInfo = { account: OwnAccount | null; nickname: string | null };
/** Its answer: your account, and names typed by hand, whose server is not known. */
export type SetupAnswer = { nickname: string; account: PlayerRef[]; names: string[] };

export type BuddyDependencies = {
  live: LiveService;
  scouts: { status(request: ScoutRequest, signals: ScoutSignals): ScoutStatus; stopOthers(gameId: string | null): void };
  known: Pick<KnownPlayers, "find" | "nicknameOf" | "setMe" | "newLists">;
  settings: Pick<SettingsFile, "value" | "save">;
  repalyzer: {
    app: { readonly installed: boolean; look(): Promise<void>; open(replay?: string): Promise<void> };
    replays: { find(loadedAt: number): Promise<string | null> };
    barcodes: { add(at: number, opponent: LivePlayer): void };
  };
  checkConnection: () => Promise<unknown>;
  onState: (state: BuddyState) => void;
  now?: () => number;
};

const lower = (value: string) => value.toLocaleLowerCase();
const playerKey = (player: PlayerRef) => `${player.gateway}|${lower(player.name)}`;
/** The player's ID, first, and every other ID on their Battle.net account. */
const idsOf = (player: LivePlayer) => [{ toon: player.name, gateway: player.gateway }, ...(player.profile?.accounts ?? [])];
const keysOf = (player: LivePlayer) => new Set(idsOf(player).map((id) => playerKey({ name: id.toon, gateway: id.gateway })));

const CHECKING: Connection = { state: "checking", title: "Checking…", detail: "Looking for StarCraft: Remastered." };
const DISCONNECTED: Record<StarCraftConnectionState, [title: string, detail: string]> = {
  "process-not-running": ["StarCraft is not running", "Start StarCraft: Remastered and log in to Battle.net."],
  "api-port-not-found": ["Waiting for login", "StarCraft is running. Finish logging in to Battle.net inside the game."],
  "port-discovery-failed": ["Cannot find StarCraft", "Windows blocked the search for StarCraft's local connection."],
  "api-request-failed": ["StarCraft is not answering", "StarCraft is running, but its local connection does not answer yet. Trying again every few seconds."],
};

export class Buddy {
  private timer: NodeJS.Timeout | null = null;
  private connection = CHECKING;
  private checking = false;
  private nextCheckAt = 0;
  private gameId: string | null = null;
  private learnedGameId: string | null = null;
  /** withMine: your own profile was there, with your other IDs. */
  private scout: { key: string; status: ScoutStatus; withMine: boolean } | null = null;
  private repairNote: string | null = null;
  private repairDone = false;
  private repairEndedAt = 0;
  private replay: { gameId: string; file: string | null; lookedAt: number; looking: boolean } | null = null;
  /** StarCraft was closed with this game on the card. */
  private closedGameId: string | null = null;
  /** The Known Player that Not me took the mark off, for when it was pressed by mistake. */
  private unlinked: string | null = null;
  private sent = "";
  private readonly now: () => number;

  constructor(private readonly deps: BuddyDependencies) { this.now = deps.now ?? Date.now; }

  start(): void {
    if (this.timer) return;
    this.lookForRepalyzer();
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.deps.scouts.stopOthers(null);
  }

  // ---- What the window can ask for ----
  setTracking(on: boolean): void {
    this.deps.settings.save({ tracking: on });
    if (on) { this.connection = CHECKING; this.nextCheckAt = 0; }
    else { this.deps.scouts.stopOthers(null); this.scout = null; }
    this.tick();
  }

  /** Marks a player of this game as you, for good. Takes the mark off the other one, in case it was set by mistake. */
  thisIsMe(player: PlayerRef): void {
    const players = this.deps.live.status().game?.players ?? [];
    const me = players.find((p) => playerKey(p) === playerKey(player));
    if (!me) return;
    for (const other of players) if (other !== me) this.unmark(other);
    this.remember(playerKey(me));
    if (this.unlinked !== null && this.deps.settings.value.knownMe === null && this.isPlayer(me, this.unlinked)) this.deps.settings.save({ knownMe: this.unlinked });
    this.unlinked = null;
    this.tick();
  }

  notMe(player: PlayerRef): void {
    const found = this.deps.live.status().game?.players.find((p) => playerKey(p) === playerKey(player));
    if (found) {
      this.unmark(found);
      if (this.isKnownMe(found)) { this.unlinked = this.deps.settings.value.knownMe; this.deps.settings.save({ knownMe: null }); }
    }
    this.tick();
  }

  /** "This is me" in Known Players: any ID of that player is you. */
  setKnownMe(id: string | null): void {
    this.unlinked = null;
    this.deps.settings.save({ knownMe: id });
    this.tick();
  }

  /** For the question who you are. Asked again and again while it is open: you may still be logging in. */
  async setupInfo(): Promise<SetupInfo> {
    const account = await this.deps.live.ownAccount(), me = this.deps.known.nicknameOf(this.deps.settings.value.knownMe);
    return { account, nickname: me ?? (account ? this.deps.known.find(account.ids.map((id) => id.name)).find((match) => !match.uncertain)?.player.nickname ?? null : null) };
  }

  /** You, for good: your account by ID and server, which no one else can have, and in Known Players by name. */
  finishSetup({ nickname, account, names }: SetupAnswer): void {
    const { self, knownMe } = this.deps.settings.value, keys = account.map(playerKey);
    this.deps.settings.save({ self: [...self.filter((key) => !keys.includes(key)), ...keys].slice(-MAX_SELF) });
    this.deps.settings.save({ knownMe: this.deps.known.setMe(nickname, account.map((id) => id.name), names, knownMe), setupDone: true });
    this.tick();
  }

  /** Not now: it is not asked again by itself. */
  skipSetup(): void { this.deps.settings.save({ setupDone: true }); this.update(); }

  /** Opens the game on the card in the Repalyzer. */
  async openReplay(): Promise<void> {
    const { game } = this.deps.live.status();
    // Looked for again: LastReplay.rep can be another game by now.
    const file = game && (await this.deps.repalyzer.replays.find(game.startedAt));
    if (!file) throw new Error("The replay of this game is no longer there.");
    await this.deps.repalyzer.app.open(file);
  }

  /** At the start and whenever the window is used again: it can have been installed meanwhile. */
  lookForRepalyzer(): void { void this.deps.repalyzer.app.look().then(() => this.update()); }

  openRepalyzer(): Promise<void> { return this.deps.repalyzer.app.open(); }

  mapPicture(hash: string): Promise<Uint8Array | null> { return this.deps.live.mapPicture(hash); }

  async repairCache(): Promise<void> {
    this.repairNote = "Repairing…"; this.repairDone = false;
    this.update();
    try {
      const result = await this.deps.live.resetCache();
      this.repairDone = result.ok;
      this.repairNote = !result.ok ? result.message
        : result.renamedTo ? `Done: the old cache is now ${result.renamedTo}. Start StarCraft: Remastered; it makes a fresh cache.`
          : "There was no cache folder to repair. Start StarCraft: Remastered.";
    } catch (error) {
      this.repairNote = `The cache folder could not be renamed: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.repairEndedAt = this.now();
    this.update();
  }

  // ---- Each second ----
  tick(): void {
    if (this.deps.settings.value.tracking) {
      if (!this.checking && this.now() >= this.nextCheckAt) void this.check();
      this.deps.live.tick();
      const { cache, game } = this.deps.live.status();
      // A failed repair's message goes after a while, unless the cache is stuck; a done one stays until the next game.
      if (this.repairNote && !this.repairDone && !cache.stuck && this.repairNote !== "Repairing…" && this.now() - this.repairEndedAt >= REPAIR_NOTE_MS) this.repairNote = null;
      if (game && game.id !== this.gameId) {
        this.gameId = game.id;
        this.repairNote = null;
        this.deps.scouts.stopOthers(game.id);
      }
      if (game) { this.learnSelf(game); this.runScout(game); }
      if (game) this.lookForReplay(game);
      if (game && this.deps.settings.value.repalyzer) this.noteBarcode(game);
    }
    this.update();
  }

  private async check(): Promise<void> {
    this.checking = true;
    try {
      await this.deps.checkConnection();
      this.connection = { state: "connected", title: "Connected", detail: "Connected to StarCraft: Remastered." };
      this.nextCheckAt = this.now() + RECHECK_CONNECTED_MS;
    } catch (error) {
      const [title, detail] = DISCONNECTED[error instanceof StarCraftApiError ? error.state : "api-request-failed"];
      this.connection = { state: "disconnected", title, detail };
      this.nextCheckAt = this.now() + RECHECK_DISCONNECTED_MS;
      if (error instanceof StarCraftApiError && error.state === "process-not-running") this.closedGameId = this.deps.live.status().game?.id ?? null;
    } finally { this.checking = false; }
    this.update();
  }

  // ---- Who is who: you are the player marked on a card or at the first start, else your Known Player. A mark is made by itself
  // for the ID that the matchmaking screen was opened with, or else for the one account in two games running ----
  private isMarked(player: LivePlayer): boolean {
    const keys = keysOf(player);
    return this.deps.settings.value.self.some((key) => keys.has(key));
  }

  private isKnownMe(player: LivePlayer): boolean {
    const { knownMe } = this.deps.settings.value;
    return knownMe !== null && this.isPlayer(player, knownMe);
  }
  private isPlayer(player: LivePlayer, id: string): boolean { return this.knownOf(player).some((match) => match.player.id === id && !match.uncertain); }

  /** The one player of the game that is you; nobody while it is not clear. A mark counts more than a name, which others can share. */
  private findMe(players: LivePlayer[]): LivePlayer | null {
    const marked = players.filter((p) => this.isMarked(p));
    const me = marked.length ? marked : players.filter((p) => this.isKnownMe(p));
    return me.length === 1 ? me[0] : null;
  }

  private knownOf(player: LivePlayer) { return this.deps.known.find(idsOf(player).map((id) => id.toon)); }

  private remember(key: string): void {
    this.deps.settings.save({ self: [...this.deps.settings.value.self.filter((k) => k !== key), key].slice(-MAX_SELF) });
  }

  private unmark(player: LivePlayer): void {
    const keys = keysOf(player), self = this.deps.settings.value.self;
    if (self.some((key) => keys.has(key))) this.deps.settings.save({ self: self.filter((key) => !keys.has(key)) });
  }

  /** Once per game, when both players are there: they come a moment after the game itself does. */
  private learnSelf(game: NonNullable<LiveStatus["game"]>): void {
    if (game.id === this.learnedGameId || game.players.length !== 2 || game.players.some((p) => p.state === "loading")) return;
    const { ownId } = game;
    // Without it every ID of both accounts is needed: one of two accounts can be back under another ID.
    if (!ownId && game.players.some((p) => p.state !== "ready")) return;
    this.learnedGameId = game.id;
    const previous = new Set(this.deps.settings.value.previousPlayers);
    const mine = game.players.filter((p) => { const keys = keysOf(p); return ownId ? keys.has(playerKey(ownId)) : [...keys].some((key) => previous.has(key)); });
    this.deps.settings.save({ previousPlayers: game.players.flatMap((p) => [...keysOf(p)]) });
    if (mine.length === 1 && !game.players.some((p) => this.isMarked(p) || this.isKnownMe(p))) this.remember(playerKey(mine[0]));
  }

  /** Only for your own 1v1: it needs to know who the opponent is. */
  private runScout(game: NonNullable<LiveStatus["game"]>): void {
    const me = this.findMe(game.players), them = game.players.find((p) => p !== me);
    if (game.players.length !== 2 || !me || me.state === "loading" || !them?.profile) { this.scout = null; return; }
    // Without your own profile only your other IDs are missing, for your record against them; it is still being asked for.
    const mine = me.profile ?? { season: them.profile.season, buckets: [], accounts: [] };
    const key = `${game.id}|${playerKey(them)}`;
    const withMine = Boolean(me.profile);
    // Done, unless your own profile came after it: your other IDs then still count.
    if (this.scout?.key === key && this.scout.status.state === "done" && this.scout.withMine === withMine) return;
    const status = this.deps.scouts.status({
      gameId: game.id, name: them.name, gateway: them.gateway, profile: them.profile, me: { name: me.name, gateway: me.gateway, profile: mine },
    }, game);
    this.scout = { key, status, withMine };
  }

  // ---- After the game, and for the Repalyzer ----
  private noteBarcode(game: NonNullable<LiveStatus["game"]>): void {
    const me = this.findMe(game.players), them = game.players.find((p) => p !== me);
    if (me && them && game.players.length === 2) this.deps.repalyzer.barcodes.add(game.startedAt, them);
  }

  /** Its replay is there, StarCraft was closed, or no game takes that long. */
  private isOver(game: NonNullable<LiveStatus["game"]>): boolean {
    return this.closedGameId === game.id || (this.replay?.gameId === game.id && this.replay.file !== null) || this.now() - game.startedAt > REPLAY_WAIT_MS;
  }

  private lookForReplay(game: NonNullable<LiveStatus["game"]>): void {
    if (this.replay?.gameId !== game.id) this.replay = { gameId: game.id, file: null, lookedAt: this.now(), looking: false };
    const replay = this.replay, now = this.now();
    if (replay.file || replay.looking || now - replay.lookedAt < REPLAY_LOOK_MS || now - game.startedAt > REPLAY_WAIT_MS) return;
    replay.looking = true; replay.lookedAt = now;
    void this.deps.repalyzer.replays.find(game.startedAt).catch(() => null).then((file) => { replay.file = file; replay.looking = false; if (file) this.update(); });
  }

  // ---- State for the window ----
  private view(player: LivePlayer, me: LivePlayer | null): PlayerView {
    const known = player.state === "loading" ? [] : this.knownOf(player);
    const shown = new Set([...idsOf(player).map((id) => lower(id.toon)), ...known.map(({ player: p }) => lower(p.nickname))]);
    const names = known.flatMap(({ player: p, uncertain }) => (uncertain ? [] : p.names)).filter((name) => !shown.has(lower(name)));
    return {
      ...player, isMe: player === me,
      known: known.map(({ player: { id, nickname, note }, via, uncertain }) => ({ id, nickname, note, via, ...(uncertain ? { uncertain } : {}) })),
      alsoKnownAs: [...new Map(names.map((name) => [lower(name), name])).values()],
    };
  }

  state(): BuddyState {
    const { tracking, knownMe, self, setupDone, sound, openWithStarCraft, repalyzer, textSize } = this.deps.settings.value, nickname = this.deps.known.nicknameOf(knownMe);
    const you = knownMe !== null && nickname !== null ? { id: knownMe, nickname } : self.length ? { id: null, nickname: null } : null;
    const { cache, game } = this.deps.live.status(), me = game ? this.findMe(game.players) : null;
    return {
      tracking, connection: this.connection, cache: tracking ? cache : null, repairNote: this.repairNote,
      game: tracking && game ? { id: game.id, startedAt: game.startedAt, mapHash: game.mapHash, players: game.players.map((p) => this.view(p, me)) } : null,
      scout: tracking ? this.scout?.status ?? null : null,
      you, setup: !setupDone && !you,
      ready: tracking && game && this.scout && ["replays", "done"].includes(this.scout.status.state) ? game.id : null,
      options: { sound, openWithStarCraft, repalyzer, textSize },
      newLists: this.deps.known.newLists,
      repalyzer: { installed: this.deps.repalyzer.app.installed },
      over: Boolean(tracking && game && this.isOver(game)),
      replaySaved: Boolean(tracking && repalyzer && game && this.replay?.gameId === game.id && this.replay.file),
    };
  }

  private update(): void {
    const state = this.state(), text = JSON.stringify(state);
    if (text === this.sent) return;
    this.sent = text;
    this.deps.onState(state);
  }
}
