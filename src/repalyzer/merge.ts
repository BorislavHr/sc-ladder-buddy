// Brings the Known Players of this app ("mine") and of the Repalyzer ("theirs") together. The files have the same format
// and provided players have the same ids in both. Pure functions; lists.ts reads and writes the files.
import { nameKey, type KnownGroup, type KnownPlayer } from "../known-players/store.js";

export type List = { players: KnownPlayer[]; groups: KnownGroup[] };
export type Merged = List & {
  /** Players and groups that had their own id here and got the Repalyzer's: they are the same one. */
  renamed: Map<string, string>;
};

const MAX_NAMES = 200, MAX_GROUPS = 200, MAX_PLAYERS = 10_000;
const keysOf = (player: KnownPlayer) => new Set(player.names.map(nameKey));
/** Order of the fields and of the names does not count. */
const sameContent = (a: KnownPlayer, b: KnownPlayer) => a.nickname === b.nickname && a.group === b.group && a.note === b.note
  && (a.findNames === true) === (b.findNames === true) && a.names.length === b.names.length && b.names.every((name) => a.names.includes(name));

/** The same person or group entered in both apps on its own: same name, and the other list does not have this id. */
function sameOnes(mine: List, theirs: List, base: List | null, me: { mine: string | null; theirs: string | null }): Map<string, string> {
  const renamed = new Map<string, string>();
  const pair = <T extends { id: string }>(own: T[], other: T[], before: T[], name: (item: T) => string | null) => {
    const skip = new Set(before.map((item) => item.id)), ownIds = new Set(own.map((item) => item.id)), otherIds = new Set(other.map((item) => item.id));
    const free = new Map(other.filter((item) => !ownIds.has(item.id) && !skip.has(item.id) && name(item) !== null).map((item) => [name(item)!, item.id]));
    for (const item of own) {
      const key = name(item), id = key !== null && !otherIds.has(item.id) && !skip.has(item.id) ? free.get(key) : undefined;
      if (id !== undefined) { renamed.set(item.id, id); free.delete(key!); }
    }
  };
  pair(mine.groups, theirs.groups, base?.groups ?? [], (group) => nameKey(group.name));
  pair(mine.players, theirs.players, base?.players ?? [], (player) => (player.source ? null : nameKey(player.nickname)));
  // You are one person, whatever nickname each app has for you.
  const has = (list: List, id: string) => list.players.some((player) => player.id === id);
  if (me.mine && me.theirs && has(mine, me.mine) && has(theirs, me.theirs) && !has(theirs, me.mine) && !has(mine, me.theirs)) {
    for (const [from, to] of renamed) if (to === me.theirs) renamed.delete(from);
    renamed.set(me.mine, me.theirs);
  }
  return renamed;
}

function mergePlayer(mine: KnownPlayer, theirs: KnownPlayer, base: KnownPlayer | undefined): KnownPlayer {
  // An edited player counts more than the provided one as it came, then the later edit.
  const mineFirst = !mine.source !== !theirs.source ? !mine.source : mine.updatedAt > theirs.updatedAt;
  const pick = <T>(field: (player: KnownPlayer) => T): T => {
    const m = field(mine), t = field(theirs);
    if (m === t || (base && field(base) === t)) return m;
    if (base && field(base) === m) return t;
    return mineFirst ? m : t;
  };
  let names: string[];
  if (base) {
    const before = keysOf(base), m = keysOf(mine), t = keysOf(theirs);
    names = [...theirs.names, ...mine.names].filter((name) => { const key = nameKey(name); return !before.has(key) || (m.has(key) && t.has(key)); });
  } else if (!mine.source !== !theirs.source) names = (mineFirst ? mine : theirs).names; // What you took off a provided player stays off.
  else names = [...theirs.names, ...mine.names];
  const { source: _source, findNames: _findNames, ...rest } = theirs;
  return {
    ...rest, nickname: pick((p) => p.nickname), group: pick((p) => p.group), note: pick((p) => p.note),
    ...(pick((p) => p.findNames === true) ? { findNames: true as const } : {}),
    names: [...new Map(names.map((name) => [nameKey(name), name])).values()].slice(0, MAX_NAMES),
    updatedAt: Math.max(mine.updatedAt, theirs.updatedAt), ...(mine.source && theirs.source ? { source: theirs.source } : {}),
  };
}

/** A name that each list gives to someone else goes to the later edit. One that a list itself has twice stays as it is. */
function settleNames(players: KnownPlayer[], mine: List, theirs: List): KnownPlayer[] {
  const owners = (list: KnownPlayer[]) => {
    const map = new Map<string, KnownPlayer[]>();
    for (const player of list) for (const name of player.names) { const key = nameKey(name); map.set(key, [...(map.get(key) ?? []), player]); }
    return map;
  };
  const mineOwners = owners(mine.players), theirOwners = owners(theirs.players), loses = new Map<string, Map<string, KnownPlayer>>();
  for (const [key, shared] of owners(players)) {
    if (shared.length < 2 || (mineOwners.get(key)?.length ?? 0) > 1 || (theirOwners.get(key)?.length ?? 0) > 1) continue;
    const theirsToo = (player: KnownPlayer) => (theirOwners.get(key)?.some((p) => p.id === player.id) ? 1 : 0);
    const [winner, ...others] = [...shared].sort((a, b) => Number(Boolean(a.source)) - Number(Boolean(b.source)) || b.updatedAt - a.updatedAt || theirsToo(b) - theirsToo(a));
    for (const player of others) loses.set(player.id, new Map([...(loses.get(player.id) ?? []), [key, winner]]));
  }
  return players.map((player) => {
    const lost = loses.get(player.id);
    if (!lost) return player;
    const { source, ...rest } = player, edited = [...lost.values()].some((winner) => !winner.source);
    return { ...rest, names: player.names.filter((name) => !lost.has(nameKey(name))), ...(source && !edited ? { source } : {}) };
  });
}

/**
 * Both lists as one. base is how they were after the last time: what changed since in one of them is taken over, also what
 * was removed. Without a base nothing is removed.
 */
export function mergeLists(own: List, theirs: List, base: List | null, me: { mine: string | null; theirs: string | null } = { mine: null, theirs: null }): Merged {
  const renamed = sameOnes(own, theirs, base, me), id = (value: string) => renamed.get(value) ?? value;
  const mine: List = {
    groups: own.groups.map((group) => ({ ...group, id: id(group.id) })),
    players: own.players.map((player) => ({ ...player, id: id(player.id), group: player.group === null ? null : id(player.group) })),
  };
  function together<T extends { id: string }>(ours: T[], other: T[], before: T[] | undefined, same: (a: T, b: T) => boolean, both: (m: T, t: T, b: T | undefined) => T): T[] {
    const m = new Map(ours.map((item) => [item.id, item])), t = new Map(other.map((item) => [item.id, item])), b = new Map((before ?? []).map((item) => [item.id, item]));
    return [...new Set([...t.keys(), ...m.keys()])].flatMap((key) => {
      const here = m.get(key), there = t.get(key), was = b.get(key);
      if (here && there) return [both(here, there, was)];
      const only = (here ?? there)!;
      // Gone from one list: removed there, unless the other one changed it meanwhile.
      return was && same(only, was) ? [] : [only];
    });
  }
  const groups = together(mine.groups, theirs.groups, base?.groups, (a, b) => a.name === b.name, (m, t, b) => (b && b.name === t.name ? m : t)).slice(0, MAX_GROUPS);
  const groupIds = new Set(["korean", "foreigner", ...groups.map((group) => group.id)]);
  const players = together(mine.players, theirs.players, base?.players, sameContent, mergePlayer).slice(0, MAX_PLAYERS);
  return { groups, renamed, players: settleNames(players, mine, theirs).map((player) => (player.group === null || groupIds.has(player.group) ? player : { ...player, group: null })) };
}

/** How many players of `after` are new or different, and how many of `before` are gone. */
export function difference(before: List, after: List): { added: number; changed: number; removed: number } {
  const old = new Map(before.players.map((player) => [player.id, player])), kept = new Set(after.players.map((player) => player.id));
  let added = 0, changed = 0;
  for (const player of after.players) { const was = old.get(player.id); if (!was) added += 1; else if (!sameContent(was, player)) changed += 1; }
  return { added, changed, removed: before.players.filter((player) => !kept.has(player.id)).length };
}
