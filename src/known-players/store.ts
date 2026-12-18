// The saved Known Players list: people, every ID they are known to use, groups and notes, matched by name. The
// Repalyzer's list has the same file format, so a list exported there can be imported here.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type KnownPlayer = {
  id: string; nickname: string; group: string | null; note: string;
  names: string[]; createdAt: number; updatedAt: number; source?: 'korean' | 'foreigner';
  /** A setting of the Repalyzer, not used here. Kept as it is, so that a shared list does not lose it. */
  findNames?: true;
};
export type KnownGroup = { id: string; name: string };
export type KnownState = { schemaVersion: 1; initialized: boolean; players: KnownPlayer[]; groups: KnownGroup[]; updates?: 'applied' | 'declined';
  /** Which provided update file was applied or declined (updatesVersion): a newer one bundled with the app is offered again. */
  updatesVersion?: string };
const builtin = new Set(['korean', 'foreigner']);
const maxPlayers = 10000, maxNames = 200;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
export const nameKey = (value: string) => value.trim().normalize('NFKC').toLocaleLowerCase().replace(/\u0307/g, '');
/** A barcode (only I, l and 1). Not offered here, but a list shared with the Repalyzer may have one. */
export const isBarcode = (value: string) => /^[Il1]+$/.test(value.trim());

export function validateState(value: unknown): KnownState {
  if (!record(value) || value.schemaVersion !== 1 || typeof value.initialized !== 'boolean' || !Array.isArray(value.players) || !Array.isArray(value.groups) || value.players.length > maxPlayers || value.groups.length > 200)
    throw new Error('Known Players JSON has an invalid version or structure.');
  const groupIds = new Set<string>(builtin), groups: KnownGroup[] = [];
  for (const raw of value.groups) {
    if (!record(raw) || typeof raw.id !== 'string' || !/^custom:[0-9a-f-]{36}$/.test(raw.id) || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 80 || groupIds.has(raw.id)) throw new Error('Known Players JSON has an invalid group.');
    groupIds.add(raw.id); groups.push({ id: raw.id, name: raw.name.trim() });
  }
  const ids = new Set<string>(), players: KnownPlayer[] = [];
  for (const raw of value.players) {
    if (!record(raw) || typeof raw.id !== 'string' || !raw.id || raw.id.length > 120 || ids.has(raw.id) ||
      typeof raw.nickname !== 'string' || !raw.nickname.trim() || raw.nickname.length > 80 ||
      !(raw.group === null || typeof raw.group === 'string' && groupIds.has(raw.group)) ||
      typeof raw.note !== 'string' || raw.note.length > 2000 ||
      !Array.isArray(raw.names) ||
      typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt) ||
      typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) ||
      !(raw.source === undefined || raw.source === 'korean' || raw.source === 'foreigner') ||
      !(raw.findNames === undefined || typeof raw.findNames === 'boolean'))
      throw new Error('Known Players JSON has an invalid player.');
    if (raw.names.length > maxNames) throw new Error(`A player can have at most ${maxNames} IDs; ${raw.nickname.trim()} would have ${raw.names.length}.`);
    const names: string[] = [], used = new Set<string>();
    for (const alias of raw.names) {
      if (typeof alias !== 'string' || !alias.trim() || alias.length > 120) throw new Error('Known Players JSON has an invalid name.');
      const key = nameKey(alias);
      if (used.has(key)) throw new Error('Known Players JSON repeats a name.');
      used.add(key); names.push(alias.trim());
    }
    ids.add(raw.id);
    players.push({ id: raw.id, nickname: raw.nickname.trim(), group: raw.group, note: raw.note.trim(), names,
      createdAt: raw.createdAt, updatedAt: raw.updatedAt, ...(raw.source ? { source: raw.source } : {}), ...(raw.findNames === true ? { findNames: true as const } : {}) });
  }
  return { schemaVersion: 1, initialized: value.initialized, players, groups, ...(value.updates === 'applied' || value.updates === 'declined' ? { updates: value.updates } : {}),
    ...(typeof value.updatesVersion === 'string' && /^[0-9a-f]{8,64}$/.test(value.updatesVersion) ? { updatesVersion: value.updatesVersion } : {}) };
}
type UpdateAccount = { id?: unknown; name?: unknown; category?: unknown; aliases?: unknown; battleNetAccounts?: unknown };
export function updatePlayers(data: unknown): { upserts: KnownPlayer[]; deletedIds: string[] } {
  if (!record(data) || !Array.isArray(data.upserts)) throw new Error('Provided Known Players updates are invalid.');
  const upserts: KnownPlayer[] = [], ids = new Set<string>();
  for (const raw of data.upserts as UpdateAccount[]) {
    if (!record(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.name !== 'string' || !raw.name.trim() || ids.has(raw.id)) continue;
    // Only the names are kept; Battle.net account details in the source file are deliberately dropped.
    const found = (Array.isArray(raw.aliases) ? raw.aliases : []).map(item => record(item) ? item.toon : null);
    const names: string[] = [], used = new Set<string>();
    for (const alias of found) {
      if (typeof alias !== 'string' || !alias.trim() || alias.length > 120 || isBarcode(alias) || used.has(nameKey(alias))) continue;
      used.add(nameKey(alias)); names.push(alias.trim());
    }
    const source = raw.category === 'korean' || raw.category === 'foreigner' ? raw.category : undefined;
    ids.add(raw.id);
    upserts.push({ id: raw.id, nickname: raw.name.trim().slice(0, 80), group: source ?? null, note: '', names: names.slice(0, maxNames), createdAt: 0, updatedAt: 0, ...(source ? { source } : {}) });
  }
  const deletedIds = Array.isArray(data.deletedIds) ? data.deletedIds.filter((id): id is string => typeof id === 'string') : [];
  return { upserts, deletedIds };
}
const empty = (): KnownState => ({ schemaVersion: 1, initialized: false, players: [], groups: [] });
export class KnownPlayersStore {
  constructor(private readonly file: string, private readonly seedsDirectory: string) {}
  private get backup(): string { return this.file + '.backup'; }
  private load(file: string): KnownState { return validateState(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as unknown); }
  /**
   * The saved list. A damaged file is set aside as known-players.corrupt-<time>.json (never overwritten, so it can be
   * looked at by hand) and the copy kept before its last change takes its place. No file at all is an empty list.
   */
  read(): KnownState {
    if (!existsSync(this.file)) return empty();
    try { return this.load(this.file); }
    catch (error) {
      let restored: KnownState;
      try { restored = this.load(this.backup); } catch { throw error; }
      const aside = this.aside('corrupt');
      renameSync(this.file, aside);
      copyFileSync(this.backup, this.file);
      console.warn(`Known Players: the saved list could not be read (${error instanceof Error ? error.message : String(error)}); it was kept as ${path.basename(aside)} and the previous copy restored.`);
      return restored;
    }
  }
  /** A name next to the list for a file to keep, for looking at or importing by hand. */
  private aside(why: 'corrupt' | 'deleted'): string { return path.join(path.dirname(this.file), `known-players.${why}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`); }
  private save(state: KnownState): KnownState {
    const valid = validateState(state);
    mkdirSync(path.dirname(this.file), { recursive: true });
    // Keep the last good file; a corrupt one never replaces a good backup.
    if (existsSync(this.file)) { try { this.load(this.file); copyFileSync(this.file, this.backup); } catch { /* Keep the existing backup. */ } }
    // The list was deleted: it starts anew, and the copy of the old one is not written over.
    else if (existsSync(this.backup)) renameSync(this.backup, this.aside('deleted'));
    const temporary = this.file + '.' + randomUUID() + '.tmp';
    writeFileSync(temporary, JSON.stringify(valid, null, 2) + '\n', 'utf8');
    renameSync(temporary, this.file);
    return valid;
  }
  private seed(group: 'korean' | 'foreigner'): KnownPlayer[] {
    const file = path.join(this.seedsDirectory, 'known-' + group + '.json');
    const data = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!record(data) || data.schemaVersion !== 1 || data.group !== group || !Array.isArray(data.players)) throw new Error('Provided Known Players list is invalid.');
    return validateState({ schemaVersion: 1, initialized: true, groups: [], players: data.players }).players.map(player => ({ ...player, source: group }));
  }
  initialize(choice: 'korean' | 'foreigner' | 'both' | 'empty'): KnownState {
    const state = this.read();
    if (state.initialized) return state;
    if (!['korean', 'foreigner', 'both', 'empty'].includes(choice)) throw new Error('Choose a provided list or start empty.');
    state.initialized = true;
    if (choice === 'korean' || choice === 'both') state.players.push(...this.seed('korean'));
    if (choice === 'foreigner' || choice === 'both') state.players.push(...this.seed('foreigner'));
    return this.save(state);
  }
  addProvided(group: 'korean' | 'foreigner'): KnownState {
    if (!builtin.has(group)) throw new Error('Unknown provided list.');
    const state = this.read();
    const ids = new Set(state.players.map(player => player.id));
    state.players.push(...this.seed(group).filter(player => !ids.has(player.id)));
    state.initialized = true;
    return this.save(state);
  }
  removeProvided(group: 'korean' | 'foreigner'): KnownState {
    if (!builtin.has(group)) throw new Error('Unknown provided list.');
    const state = this.read();
    state.players = state.players.filter(player => player.source !== group);
    return this.save(state);
  }
  updatesFile(): string { return path.join(this.seedsDirectory, 'aka-updates.json'); }
  /** The bundled update file: its players and a version (part of its hash) to tell a newer file from the one applied. */
  private readUpdates(): { version: string; upserts: KnownPlayer[]; deletedIds: string[] } {
    const text = readFileSync(this.updatesFile(), 'utf8');
    return { version: createHash('sha256').update(text).digest('hex').slice(0, 16), ...updatePlayers(JSON.parse(text.replace(/^\uFEFF/, '')) as unknown) };
  }
  /**
   * The provided lists the update adds new players to: the ones in the list now (a list chosen alone stays alone), or both
   * when the list has no provided players yet.
   */
  private wantedLists(state: KnownState): Set<string> {
    const lists = new Set(state.players.map(player => player.source).filter((source): source is 'korean' | 'foreigner' => Boolean(source)));
    return lists.size ? lists : new Set(builtin);
  }
  /** Players the update brings for the lists in use, its version, and whether it is new to this list (never applied or declined). */
  updatesAvailable(): { count: number; version: string; pending: boolean } | null {
    if (!existsSync(this.updatesFile())) return null;
    const { version, upserts } = this.readUpdates(), state = this.read(), lists = this.wantedLists(state);
    const ids = new Set(state.players.map(player => player.id));
    return { count: upserts.filter(update => ids.has(update.id) || !update.source || lists.has(update.source)).length, version, pending: state.updatesVersion !== version };
  }
  applyUpdates(): KnownState {
    const { version, upserts: all, deletedIds } = this.readUpdates();
    const state = this.read(), dropped = new Set(deletedIds), lists = this.wantedLists(state);
    // New players only for the lists in use; players already here are refreshed whatever their list.
    const present = new Set(state.players.map(player => player.id));
    const upserts = all.filter(update => present.has(update.id) || !update.source || lists.has(update.source));
    const players = state.players.filter(player => !dropped.has(player.id) || !player.source);
    for (const update of upserts) {
      const index = players.findIndex(player => player.id === update.id);
      if (index < 0) { players.push({ ...update, createdAt: Date.now(), updatedAt: Date.now() }); continue; }
      const old = players[index];
      if (old.source) { players[index] = { ...update, createdAt: old.createdAt, updatedAt: old.updatedAt, ...(old.findNames ? { findNames: true as const } : {}) }; continue; }
      const used = new Set(old.names.map(nameKey));
      const extra = update.names.filter(name => !used.has(nameKey(name)));
      if (extra.length) players[index] = { ...old, names: [...old.names, ...extra].slice(0, maxNames), updatedAt: Date.now() };
    }
    // The same name must not sit on two players; the newer list wins for unedited entries.
    const owner = new Map<string, string>();
    for (const update of upserts) for (const name of update.names) owner.set(nameKey(name), update.id);
    const cleaned = players.map(player => {
      if (!player.source) return player;
      const names = player.names.filter(name => !owner.has(nameKey(name)) || owner.get(nameKey(name)) === player.id);
      return names.length === player.names.length ? player : { ...player, names };
    });
    state.players = cleaned.slice(0, maxPlayers);
    state.initialized = true;
    state.updates = 'applied';
    state.updatesVersion = version;
    return this.save(state);
  }
  declineUpdates(): KnownState {
    const state = this.read();
    state.updates = 'declined';
    if (existsSync(this.updatesFile())) state.updatesVersion = this.readUpdates().version;
    return this.save(state);
  }
  upsert(value: unknown): KnownState {
    if (!record(value)) throw new Error('Player details are invalid.');
    const state = this.read(), id = typeof value.id === 'string' && value.id ? value.id : 'user:' + randomUUID();
    const old = state.players.find(player => player.id === id);
    const player = validateState({ schemaVersion: 1, initialized: true, groups: state.groups,
      players: [{ id, nickname: value.nickname, group: value.group ?? null, note: value.note ?? '', names: value.names,
        createdAt: old?.createdAt ?? Date.now(), updatedAt: Date.now(),
        // An edit here keeps what the Repalyzer set.
        ...((value.findNames ?? old?.findNames) === true ? { findNames: true } : {}) }] }).players[0];
    state.players = old ? state.players.map(item => item.id === id ? player : item) : [...state.players, player];
    state.initialized = true;
    return this.save(state);
  }
  /** Gives these names to one player, and takes them off anyone else. */
  assign(names: string[], id: string): KnownState {
    const given = new Map(names.map(name => [nameKey(name), name.trim()]));
    if (!given.size || [...given.values()].some(name => !name || name.length > 120 || isBarcode(name))) throw new Error('Choose a usable name.');
    const state = this.read();
    if (!state.players.some(player => player.id === id)) throw new Error('Choose a Known Player.');
    state.players = state.players.map(player => {
      const kept = player.id === id ? player.names : player.names.filter(alias => !given.has(nameKey(alias)));
      const has = new Set(kept.map(nameKey));
      const added = player.id === id ? [...given].filter(([key]) => !has.has(key)).map(([, name]) => name) : [];
      if (!added.length && kept.length === player.names.length) return player;
      const { source: _source, ...edited } = player;
      return { ...edited, names: [...kept, ...added], updatedAt: Date.now() };
    });
    return this.save(state);
  }
  remove(id: string): KnownState {
    const state = this.read();
    state.players = state.players.filter(player => player.id !== id);
    return this.save(state);
  }
  addGroup(name: string): KnownState {
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('Enter a group name.');
    const state = this.read();
    if (state.groups.some(group => nameKey(group.name) === nameKey(name))) throw new Error('That group already exists.');
    state.groups.push({ id: 'custom:' + randomUUID(), name: name.trim() });
    return this.save(state);
  }
  renameGroup(id: string, name: string): KnownState {
    if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('Enter a group name.');
    const state = this.read(), group = state.groups.find(item => item.id === id);
    if (!group) throw new Error('Group not found.');
    if (state.groups.some(item => item.id !== id && nameKey(item.name) === nameKey(name))) throw new Error('That group already exists.');
    group.name = name.trim();
    return this.save(state);
  }
  removeGroup(id: string): KnownState {
    const state = this.read();
    if (!state.groups.some(group => group.id === id)) throw new Error('Group not found.');
    state.groups = state.groups.filter(group => group.id !== id);
    state.players = state.players.map(player => player.group === id ? { ...player, group: null } : player);
    return this.save(state);
  }
  import(value: unknown): KnownState { return this.save(validateState(value)); }
}
