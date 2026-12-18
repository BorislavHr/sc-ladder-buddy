import assert from "node:assert/strict";
import test from "node:test";
import type { KnownPlayer } from "../known-players/store.js";
import { difference, mergeLists, type List } from "./merge.js";

const player = (id: string, names: string[], more: Partial<KnownPlayer> = {}): KnownPlayer => ({ id, nickname: id, group: null, note: "", names, createdAt: 1, updatedAt: 1, ...more });
const list = (players: KnownPlayer[], groups: List["groups"] = []): List => ({ players, groups });
const show = (merged: List) => Object.fromEntries(merged.players.map((p) => [p.id, p.names.join(",")]));

test("the first time both lists are put together and nobody is removed", () => {
  const merged = mergeLists(list([player("a", ["A1"]), player("b", ["B1"])]), list([player("b", ["B2"]), player("c", ["C1"])]), null);
  assert.deepEqual(show(merged), { b: "B2,B1", c: "C1", a: "A1" });
  assert.deepEqual(difference(list([player("b", ["B2"]), player("c", ["C1"])]), merged), { added: 1, changed: 1, removed: 0 });
});

test("afterwards additions, changes and removals go both ways", () => {
  const base = list([player("stays", ["S1", "S2"]), player("goneHere", ["G"]), player("goneThere", ["H"]), player("edited", ["E"], { note: "old" })]);
  const mine = list([player("stays", ["S1", "S2", "S3"]), player("goneThere", ["H"]), player("edited", ["E"], { note: "new", updatedAt: 5 }), player("newHere", ["N"])]);
  const theirs = list([player("stays", ["S2"], { nickname: "Renamed", updatedAt: 9 }), player("goneHere", ["G"]), player("edited", ["E"], { note: "old" }), player("newThere", ["M"])]);
  const merged = mergeLists(mine, theirs, base);
  assert.deepEqual(show(merged), { stays: "S2,S3", edited: "E", newThere: "M", newHere: "N" });
  assert.equal(merged.players.find((p) => p.id === "edited")!.note, "new");
  assert.equal(merged.players.find((p) => p.id === "stays")!.nickname, "Renamed");
  // Once more, with both lists the same: nothing moves.
  assert.deepEqual(difference(merged, mergeLists(merged, merged, merged)), { added: 0, changed: 0, removed: 0 });
});

test("someone removed in one app and changed in the other stays; a field changed in both goes to the later edit", () => {
  const base = list([player("x", ["X"]), player("y", ["Y"], { note: "0" })]);
  const merged = mergeLists(list([player("x", ["X", "X2"]), player("y", ["Y"], { note: "mine", updatedAt: 3 })]), list([player("y", ["Y"], { note: "theirs", updatedAt: 2 })]), base);
  assert.deepEqual(show(merged), { y: "Y", x: "X,X2" });
  assert.equal(merged.players.find((p) => p.id === "y")!.note, "mine");
});

test("a name moved to someone else does not come back or end up on two players", () => {
  const base = list([player("p", ["One", "Two"], { source: "korean" }), player("q", ["Q"])]);
  const moved = list([player("p", ["One"], { updatedAt: 7 }), player("q", ["Q", "Two"], { updatedAt: 7 })]);
  assert.deepEqual(show(mergeLists(moved, base, base)), { p: "One", q: "Q,Two" });
  assert.deepEqual(show(mergeLists(base, moved, null)), { p: "One", q: "Q,Two" }, "also the first time");
  // Each app gave it to another new player: the later one has it.
  const both = mergeLists(list([player("r", ["Same", "R"], { updatedAt: 8 })]), list([player("s", ["same", "S"], { updatedAt: 4 })]), null);
  assert.deepEqual(show(both), { s: "S", r: "Same,R" });
  // A name that a list has twice on its own is not touched.
  const twice = list([player("t", ["T"]), player("u", ["t"])]);
  assert.deepEqual(show(mergeLists(twice, twice, null)), { t: "T", u: "t" });
});

test("the same person or group entered in both apps becomes one, and so do you", () => {
  const mine = list([player("user:1", ["Alt1"], { nickname: "Bob", group: "custom:1" }), player("user:me", ["MyId"], { nickname: "Nick" })], [{ id: "custom:1", name: "Clan" }]);
  const theirs = list([player("user:2", ["Alt2"], { nickname: "bob", group: "custom:2" }), player("user:you", ["MyId", "Other"], { nickname: "Me" })], [{ id: "custom:2", name: "clan" }]);
  const merged = mergeLists(mine, theirs, null, { mine: "user:me", theirs: "user:you" });
  assert.deepEqual(show(merged), { "user:2": "Alt2,Alt1", "user:you": "MyId,Other" });
  assert.deepEqual([merged.groups.length, merged.players[0].group], [1, "custom:2"]);
  assert.deepEqual([...merged.renamed], [["custom:1", "custom:2"], ["user:1", "user:2"], ["user:me", "user:you"]]);
});

test("a provided player stays provided until one app edits it, and a removed group leaves its players", () => {
  const pro = player("seed", ["A", "B"], { source: "korean", group: "korean" }), edited = player("seed", ["A"], { group: "korean", updatedAt: 2 });
  assert.equal(mergeLists(list([pro]), list([pro]), null).players[0].source, "korean");
  const once = mergeLists(list([edited]), list([pro]), null).players[0];
  assert.deepEqual([once.names, once.source], [["A"], undefined], "what you took off stays off");
  const group = { id: "custom:g", name: "G" }, base = list([player("a", ["A"], { group: group.id })], [group]);
  const merged = mergeLists(list([player("a", ["A"])], []), base, base);
  assert.deepEqual([merged.groups, merged.players[0].group], [[], null]);
});

test('"Find their other names", set in the Repalyzer, comes across and goes when it is turned off there', () => {
  const base = list([player("x", ["X"])]);
  const on = mergeLists(list([player("x", ["X"])]), list([player("x", ["X"], { findNames: true, updatedAt: 2 })]), base);
  assert.equal(on.players[0].findNames, true);
  assert.equal(difference(list([player("x", ["X"])]), on).changed, 1);
  const off = mergeLists(on, list([player("x", ["X"], { updatedAt: 3 })]), on);
  assert.equal(off.players[0].findNames, undefined);
});
