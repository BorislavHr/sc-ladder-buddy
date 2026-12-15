// The Known Players the app works with: the saved list (store.ts) kept in memory with an index by name, because every
// player of a game is looked up once a second. The window changes the list only through run().
import { isBarcode, nameKey, KnownPlayersStore, type KnownGroup, type KnownPlayer, type KnownState } from "./store.js";

const MAX_IMPORT = 4 * 1024 * 1024;

/** A Known Player found by one of their names. */
export type KnownMatch = { player: KnownPlayer; via: string };
export type KnownPlayersView = {
  players: KnownPlayer[];
  groups: KnownGroup[];
  /** The newer provided list that came with the app: how many players, and whether it is in the list already. */
  updates: { count: number; pending: boolean };
  /** Why the saved list could not be read; it is empty then and nothing is written over the file. */
  error: string | null;
};

type Provided = "korean" | "foreigner";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class KnownPlayers {
  private readonly store: KnownPlayersStore;
  private players: KnownPlayer[] = [];
  private groups: KnownGroup[] = [];
  private byName = new Map<string, KnownPlayer[]>();
  private error: string | null = null;
  /** Goes up with every change. */
  revision = 0;

  /** file: the saved list. provided: the folder with the lists that come with the app, all in use from the first start. */
  constructor(file: string, provided: string) {
    this.store = new KnownPlayersStore(file, provided);
    try {
      if (!this.store.read().initialized) { this.store.initialize("both"); this.store.applyUpdates(); }
      this.load();
    } catch (error) {
      this.error = message(error);
      console.warn("[known players] the list could not be read:", error);
    }
  }

  private load(): void {
    const { players, groups } = this.store.read();
    this.players = players; this.groups = groups; this.error = null; this.revision += 1;
    this.byName = new Map();
    for (const player of players) for (const name of player.names) {
      const key = nameKey(name), owners = this.byName.get(key);
      if (owners) owners.push(player); else this.byName.set(key, [player]);
    }
  }

  /**
   * Who plays on a Battle.net account with these IDs, the one in the game first. That ID decides when it belongs to a Known
   * Player; otherwise every player that another ID belongs to. A name that two players share tells nothing.
   */
  find(ids: string[]): KnownMatch[] {
    const found = new Map<string, KnownMatch>();
    for (const [i, name] of ids.entries()) {
      const owners = this.byName.get(nameKey(name));
      if (owners?.length !== 1) continue;
      const match = { player: owners[0], via: name };
      if (i === 0) return [match];
      if (!found.has(match.player.id)) found.set(match.player.id, match);
    }
    return [...found.values()];
  }

  nicknameOf(id: string | null): string | null { return this.players.find((player) => player.id === id)?.nickname ?? null; }

  /**
   * Saves you as a Known Player with these names and returns the id. It is the player that is you already (me), or the one
   * who has an ID of your own Battle.net account, or a new one. A name that someone else had becomes yours. Barcodes are left out.
   */
  setMe(nickname: string, account: string[], others: string[], me: string | null): string {
    const usable = new Map<string, string>();
    for (const name of [...account, ...others]) if (name.trim() && !isBarcode(name) && !usable.has(nameKey(name))) usable.set(nameKey(name), name.trim());
    const names = [...usable.values()];
    let id = me !== null && this.nicknameOf(me) !== null ? me : this.find(account)[0]?.player.id;
    if (id === undefined) {
      const before = new Set(this.players.map((player) => player.id));
      this.run("upsert", { nickname, names: [] });
      id = this.players.find((player) => !before.has(player.id))!.id;
    }
    if (names.length) this.run("assign", { id, names });
    const player = this.players.find((p) => p.id === id)!;
    // Saved as your own entry, so that removing a provided list does not remove you.
    if (player.source || player.nickname !== nickname.trim()) this.run("upsert", { ...player, nickname });
    return id;
  }

  view(): KnownPlayersView {
    let updates = { count: 0, pending: false };
    try {
      const available = this.store.updatesAvailable();
      if (available) updates = { count: available.count, pending: available.pending && available.count > 0 };
    } catch { /* the list itself cannot be read: error says so */ }
    return { players: this.players, groups: this.groups, updates, error: this.error };
  }

  /** The whole list as it is saved; the Repalyzer's has the same format. */
  read(): KnownState { return this.store.read(); }
  exported(): string { return `${JSON.stringify(this.read(), null, 2)}\n`; }

  run(command: string, value: unknown): void {
    const { id, name, names } = (value && typeof value === "object" ? value : {}) as { id?: unknown; name?: unknown; names?: unknown };
    switch (command) {
      case "upsert": this.store.upsert(value); break;
      case "remove": this.store.remove(String(value)); break;
      case "assign": this.store.assign(Array.isArray(names) ? names.map(String) : [], String(id)); break;
      case "add-provided": this.store.addProvided(value as Provided); break;
      case "remove-provided": this.store.removeProvided(value as Provided); break;
      case "apply-updates": this.store.applyUpdates(); break;
      case "add-group": this.store.addGroup(String(value)); break;
      case "rename-group": this.store.renameGroup(String(id), String(name)); break;
      case "remove-group": this.store.removeGroup(String(value)); break;
      case "import":
        if (JSON.stringify(value ?? null).length > MAX_IMPORT) throw new Error("The Known Players file is too large.");
        this.store.import(value);
        break;
      default: throw new Error("Unknown Known Players action.");
    }
    this.load();
  }
}
