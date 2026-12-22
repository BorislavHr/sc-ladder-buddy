// Exchanges the Known Players with the Repalyzer, whose list is a file in its data folder. The Repalyzer reads that file again
// before each change it makes and notices when someone else changed it, so both apps can be open.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { KnownPlayers } from "../known-players/known-players.js";
import { KnownPlayersStore, validateState, type KnownState } from "../known-players/store.js";
import { difference, mergeLists, type List } from "./merge.js";

const RETRY_MS = 30_000;

export type ListsView = {
  /** The Repalyzer has a list on this PC. */
  found: boolean;
  sync: boolean;
  /** The last time both lists were compared and the same. */
  syncedAt: number | null;
  error: string | null;
};
export type Exchange = { added: number; changed: number };
type Me = { get: () => string | null; set: (id: string) => void };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));

export class RepalyzerLists {
  private readonly theirFile: string;
  private readonly baseFile: string;
  private on: boolean;
  private seen = "";
  private syncedAt: number | null = null;
  private error: string | null = null;
  private retryAt = 0;
  /** The list here was lost: how both lists were the last time tells nothing about what was removed. */
  private baseLost = false;

  /** repalyzerFolder and ownFolder: the data folders of both apps. */
  constructor(private readonly known: KnownPlayers, private readonly repalyzerFolder: string, private readonly ownFolder: string, private readonly me: Me, on: boolean, private readonly now = Date.now) {
    this.theirFile = path.join(repalyzerFolder, "known-players.json");
    this.baseFile = path.join(ownFolder, "known-players.synced.json");
    this.on = on;
    known.whenLost(() => this.forgetBase());
  }

  view(): ListsView { return { found: existsSync(this.theirFile), sync: this.on, syncedAt: this.syncedAt, error: this.error }; }

  /** Adds the Repalyzer's players to the list here. Nobody is removed. */
  get(): Exchange {
    const mine = this.known.read(), merged = mergeLists(mine, this.theirs(), null, { mine: this.me.get(), theirs: this.theirMe() });
    this.keepCopy("known-players.json", "known-players.before-repalyzer.json", this.ownFolder);
    this.takeOver(mine, merged);
    return difference(this.own(mine, merged.renamed), merged);
  }

  /** Adds the players here to the Repalyzer's list. Nobody is removed. */
  send(): Exchange {
    const theirs = this.theirs(), merged = mergeLists(this.known.read(), theirs, null, { mine: this.me.get(), theirs: this.theirMe() });
    this.keepCopy("known-players.json", "repalyzer-known-players.before-sending.json", this.repalyzerFolder);
    this.write(theirs, merged);
    return difference(theirs, merged);
  }

  /** Keeps both lists the same from now on, or not any more. The first time nobody is removed on either side. */
  setSync(on: boolean): void {
    if (on) {
      this.theirs();
      this.keepCopy("known-players.json", "known-players.before-repalyzer.json", this.ownFolder);
      this.keepCopy("known-players.json", "repalyzer-known-players.before-sending.json", this.repalyzerFolder);
    }
    rmSync(this.baseFile, { force: true });
    this.seen = "";
    this.error = null;
    if (on) this.exchange();
    this.on = on;
  }

  /** Called every few seconds while the window is open. True when the list here changed. */
  sync(): boolean {
    if (!this.on || (this.error && this.now() < this.retryAt)) return false;
    try {
      if (this.seen === this.stamp()) { this.error = null; return false; }
      return this.exchange();
    } catch (error) {
      if (!this.error) console.warn("[repalyzer] the player lists could not be kept the same:", error);
      this.error = message(error);
      this.retryAt = this.now() + RETRY_MS;
      return false;
    }
  }

  private forgetBase(): void {
    this.baseLost = true; this.seen = "";
    try { rmSync(this.baseFile, { force: true }); } catch { /* not used, and written over the next time */ }
  }

  private exchange(): boolean {
    const mine = this.known.read(), before = this.stamp(), theirs = this.theirs(), base = this.base();
    const merged = mergeLists(mine, theirs, base, { mine: this.me.get(), theirs: this.theirMe() });
    // Changed in the Repalyzer this very moment: the next round has both changes.
    if (this.stamp() !== before) return false;
    if (!this.same(theirs, merged)) this.write(theirs, merged);
    const changed = merged.renamed.size > 0 || !this.same(mine, merged);
    if (changed) this.takeOver(mine, merged); else this.adoptMe(merged);
    mkdirSync(this.ownFolder, { recursive: true });
    writeFileSync(`${this.baseFile}.tmp`, JSON.stringify({ schemaVersion: 1, initialized: true, players: merged.players, groups: merged.groups }), "utf8");
    renameSync(`${this.baseFile}.tmp`, this.baseFile);
    this.baseLost = false;
    this.seen = this.stamp();
    this.syncedAt = this.now();
    this.error = null;
    return changed;
  }

  private takeOver(mine: KnownState, merged: List & { renamed: Map<string, string> }): void {
    const me = this.me.get();
    this.known.run("import", { ...mine, initialized: true, players: merged.players, groups: merged.groups });
    if (me !== null && merged.renamed.has(me)) this.me.set(merged.renamed.get(me)!);
    this.adoptMe(merged);
  }
  /** The Repalyzer knows who you are and this app does not yet. */
  private adoptMe(list: List): void {
    const theirs = this.theirMe();
    if (this.me.get() === null && theirs !== null && list.players.some((player) => player.id === theirs)) this.me.set(theirs);
  }

  private same(state: List, merged: List): boolean {
    const order = (groups: List["groups"]) => JSON.stringify(groups.map(({ id, name }) => [id, name]).sort());
    const sources = new Map(merged.players.map((player) => [player.id, player.source]));
    return Object.values(difference(state, merged)).every((count) => count === 0) && order(state.groups) === order(merged.groups)
      && state.players.every((player) => player.source === sources.get(player.id));
  }
  private own(mine: KnownState, renamed: Map<string, string>): List {
    const id = (value: string) => renamed.get(value) ?? value;
    return { groups: mine.groups, players: mine.players.map((player) => ({ ...player, id: id(player.id), group: player.group === null ? null : id(player.group) })) };
  }

  /** The Repalyzer's list. It is only read here: a damaged one is the Repalyzer's to repair. */
  private theirs(): KnownState {
    if (!existsSync(this.theirFile)) throw new Error("The Repalyzer has no player list on this PC yet. Open it once, then try again.");
    const state = validateState(json(this.theirFile));
    if (!state.initialized) throw new Error("Choose your player lists in the Repalyzer first (it asks at its first start), then try again.");
    return state;
  }
  private write(theirs: KnownState, merged: List): void {
    // The same store as the Repalyzer's: it checks the list, keeps the last good file as .backup and swaps the file in one step.
    new KnownPlayersStore(this.theirFile, "").import({ ...theirs, players: merged.players, groups: merged.groups });
  }
  private theirMe(): string | null {
    try {
      const id = (json(path.join(this.repalyzerFolder, "settings.json")) as { preferences?: { thisIsMe?: unknown } } | null)?.preferences?.thisIsMe;
      return typeof id === "string" && id ? id : null;
    } catch { return null; }
  }
  private base(): List | null { if (this.baseLost) return null; try { return validateState(json(this.baseFile)); } catch { return null; } }
  /** Changes when either list does. */
  private stamp(): string {
    const file = statSync(this.theirFile, { throwIfNoEntry: false });
    return `${this.known.revision}|${file ? `${file.mtimeMs}|${file.size}` : "none"}`;
  }
  private keepCopy(name: string, copy: string, from: string): void {
    const file = path.join(from, name);
    mkdirSync(this.ownFolder, { recursive: true });
    if (existsSync(file)) copyFileSync(file, path.join(this.ownFolder, copy));
  }
}
