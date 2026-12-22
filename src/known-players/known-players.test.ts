import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { KnownPlayers } from "./known-players.js";

const provided = path.resolve("data");
function folder(t: TestContext): string {
  const made = mkdtempSync(path.join(os.tmpdir(), "buddy-known-"));
  t.after(() => rmSync(made, { recursive: true }));
  return path.join(made, "known-players.json");
}
const who = (known: KnownPlayers, ...ids: string[]) => known.find(ids).map((match) => `${match.player.nickname} via ${match.via}`);

test("both provided lists are there at the first start, with nothing left to add", (t) => {
  const known = new KnownPlayers(folder(t), provided), { players, updates, error } = known.view();
  assert.ok(players.some((p) => p.group === "korean") && players.some((p) => p.group === "foreigner"));
  assert.deepEqual([updates.pending, error], [false, null]);
  const someone = players.find((p) => p.names.length > 1)!;
  assert.deepEqual(who(known, "nobody at all", someone.names[1].toUpperCase()), [`${someone.nickname} via ${someone.names[1].toUpperCase()}`]);
});

test("the ID in the game decides; other IDs on the account count when it is not known; a shared name and barcodes tell nothing", (t) => {
  const known = new KnownPlayers(folder(t), provided);
  known.run("import", { schemaVersion: 1, initialized: true, groups: [], players: [] });
  known.run("upsert", { nickname: "One", names: ["First", "Both"] });
  known.run("upsert", { nickname: "Two", names: ["Second", "МОСТ", "both"] });
  assert.deepEqual(who(known, "second", "First"), ["Two via second"]);
  assert.deepEqual(who(known, "IlIlIl", "мост", "FIRST", "Second"), ["Two via мост", "One via FIRST"]);
  assert.deepEqual(who(known, "Both", "IlIlIl"), []);
});

test("a barcode in the list tells only when no other ID does, and then it is uncertain; it never makes someone you", (t) => {
  const known = new KnownPlayers(folder(t), provided);
  known.run("import", { schemaVersion: 1, initialized: true, groups: [], players: [] });
  known.run("upsert", { nickname: "Alice", names: ["IIlIl1", "AliceMain"] });
  known.run("upsert", { nickname: "Bob", names: ["RealBob"] });
  const found = (...ids: string[]) => known.find(ids).map((match) => [match.player.nickname, match.uncertain ?? false]);
  assert.deepEqual(found("IIlIl1", "RealBob"), [["Bob", false]], "the real ID counts more than the barcode in the game");
  assert.deepEqual(found("IIlIl1", "AliceMain"), [["Alice", false]]);
  assert.deepEqual(found("IIlIl1", "Stranger"), [["Alice", true]]);
  assert.deepEqual(found("Stranger", "IIlIl1"), [["Alice", true]]);
  const alice = known.view().players[0].id;
  assert.notEqual(known.setMe("Nick", ["IIlIl1", "NickMain"], [], null), alice);
});

test("you are saved under your nickname: a new player, the one who has an ID of your account, or the one that is you already", (t) => {
  const known = new KnownPlayers(folder(t), provided);
  const me = known.setMe("Nick", ["Mine", "IlIlIl"], ["Typed", "mine"], null);
  assert.deepEqual(known.view().players.find((p) => p.id === me)?.names, ["Mine", "Typed"], "no barcodes, nothing twice");
  assert.equal(known.setMe("Nicky", [], ["Another"], me), me);
  assert.deepEqual([known.nicknameOf(me), who(known, "another")], ["Nicky", ["Nicky via another"]]);
  const pro = known.view().players.find((p) => p.source && p.names.length > 1)!, count = known.view().players.length;
  assert.equal(known.setMe(pro.nickname, [pro.names[0]], [], null), pro.id, "you are in a provided list");
  assert.equal(known.view().players.length, count);
  known.run("remove-provided", pro.source);
  assert.equal(known.nicknameOf(pro.id), pro.nickname, "and stay when the list goes");
  // Typed only: a name someone else has becomes yours, and they stay who they are.
  const other = known.view().players.find((p) => p.source && p.names.length > 1)!, typed = known.setMe("Someone", [], [other.names[0]], null);
  assert.notEqual(typed, other.id);
  assert.deepEqual([known.nicknameOf(other.id), who(known, other.names[0])], [other.nickname, [`Someone via ${other.names[0]}`]]);
});

test("changes are saved, used at once and there at the next start; what one app exports the other can import", (t) => {
  const file = folder(t), known = new KnownPlayers(file, provided);
  known.run("remove-provided", "korean"); known.run("remove-provided", "foreigner");
  assert.equal(known.view().players.length, 0);
  known.run("upsert", { nickname: "Rival", names: ["rival1"], note: "Cheeses" });
  known.run("assign", { id: known.view().players[0].id, names: ["rival2"] });
  assert.deepEqual(who(new KnownPlayers(file, provided), "RIVAL2"), ["Rival via RIVAL2"]);
  const other = new KnownPlayers(folder(t), provided);
  other.run("import", JSON.parse(known.exported()));
  assert.deepEqual(other.view().players, known.view().players);
  assert.throws(() => known.run("no such thing", null), /Unknown/);
});

test("a list that cannot be read is told and not written over, and an import takes its place", (t) => {
  const file = folder(t);
  writeFileSync(file, "{ damaged");
  const known = new KnownPlayers(file, provided);
  assert.ok(known.view().error);
  assert.deepEqual(known.find(["Flash"]), []);
  assert.throws(() => known.run("upsert", { nickname: "X", names: ["x"] }));
  assert.equal(readFileSync(file, "utf8"), "{ damaged");
  known.run("import", { schemaVersion: 1, initialized: true, groups: [], players: [] });
  assert.equal(known.view().error, null);
});

/** The app with lists that are newer than the ones this list was made with. */
function nextVersion(t: TestContext, file: string, change: (data: { upserts: Array<{ id: string; name: string; category: string; aliases: Array<{ toon: string }> }> }) => void = () => {}): KnownPlayers {
  const newer = mkdtempSync(path.join(os.tmpdir(), "buddy-lists-"));
  t.after(() => rmSync(newer, { recursive: true }));
  for (const name of ["known-korean.json", "known-foreigner.json"]) writeFileSync(path.join(newer, name), readFileSync(path.join(provided, name)));
  const data = JSON.parse(readFileSync(path.join(provided, "aka-updates.json"), "utf8"));
  data.version = "newer";
  change(data);
  writeFileSync(path.join(newer, "aka-updates.json"), JSON.stringify(data));
  return new KnownPlayers(file, newer);
}
const updated = new Set((JSON.parse(readFileSync(path.join(provided, "aka-updates.json"), "utf8")) as { upserts: Array<{ id: string }> }).upserts.map((u) => u.id));

for (const legacy of [false, true]) test(`newer lists undo nothing you did: IDs you moved or took off, players you deleted${legacy ? ", also in a list from before that was kept" : ""}`, (t) => {
  const file = folder(t);
  let known = new KnownPlayers(file, provided);
  if (legacy) { rmSync(`${file}.provided`); known = new KnownPlayers(file, provided); }
  const [moved, trimmed, deleted, plain] = known.view().players.filter((p) => updated.has(p.id) && p.names.length > 2);
  known.run("upsert", { nickname: "Friend", names: [] });
  known.run("assign", { id: known.view().players.find((p) => p.nickname === "Friend")!.id, names: [moved.names[0]] });
  known.run("upsert", { ...trimmed, names: trimmed.names.slice(1) });
  known.run("remove", deleted.id);
  const next = nextVersion(t, file, ({ upserts }) => {
    for (const id of [trimmed.id, plain.id]) upserts.find((u) => u.id === id)!.aliases.push({ toon: `New-${id}` });
    upserts.push({ id: "new-pro", name: "NewPro", category: "korean", aliases: [{ toon: "NewProID" }, { toon: moved.names[0] }] });
  });
  assert.equal(next.newLists, true);
  next.run("apply-updates", undefined);
  assert.equal(next.newLists, false);
  assert.deepEqual(who(next, moved.names[0]), [`Friend via ${moved.names[0]}`]);
  assert.deepEqual(who(next, moved.names[1]), [`${moved.nickname} via ${moved.names[1]}`]);
  assert.deepEqual(who(next, trimmed.names[0], deleted.names[0]), []);
  assert.deepEqual(who(next, `New-${trimmed.id}`), [`${trimmed.nickname} via New-${trimmed.id}`], "but what is new comes");
  assert.deepEqual(who(next, `New-${plain.id}`), [`${plain.nickname} via New-${plain.id}`]);
  assert.deepEqual(who(next, "NewProID"), ["NewPro via NewProID"]);
});

test("lists you removed are not offered again, and one you add back leaves your own IDs alone; newer lists can be skipped", (t) => {
  const file = folder(t), known = new KnownPlayers(file, provided), pro = known.view().players.find((p) => p.source === "korean" && p.names.length > 1)!;
  known.run("remove-provided", "korean"); known.run("remove-provided", "foreigner");
  const next = nextVersion(t, file);
  assert.deepEqual([next.newLists, next.view().updates.count], [false, 0]);
  next.run("apply-updates", undefined);
  assert.equal(next.view().players.length, 0);
  next.run("upsert", { nickname: "Friend", names: [pro.names[0]] });
  next.run("add-provided", "korean");
  assert.deepEqual(who(next, pro.names[0]), [`Friend via ${pro.names[0]}`]);
  const later = nextVersion(t, file, (data) => { data.upserts[0].name += "2"; });
  assert.equal(later.newLists, true);
  later.run("decline-updates", undefined);
  assert.equal(later.newLists, false);
});

test("a provided player that only the Repalyzer had does not come back after you deleted it, and an added list is whole again", (t) => {
  const file = folder(t), known = new KnownPlayers(file, provided), pro = known.view().players.find((p) => p.source === "korean" && updated.has(p.id))!;
  const theirs = { id: "their-pro", nickname: "TheirPro", group: "korean", note: "", names: ["TheirProID"], createdAt: 0, updatedAt: 0, source: "korean" };
  known.run("import", { ...known.read(), players: [...known.read().players, theirs] });
  known.run("remove", theirs.id); known.run("remove", pro.id);
  const next = nextVersion(t, file, ({ upserts }) => { upserts.push({ id: theirs.id, name: theirs.nickname, category: "korean", aliases: [{ toon: "TheirProID" }] }); });
  next.run("apply-updates", undefined);
  assert.deepEqual([next.nicknameOf(theirs.id), next.nicknameOf(pro.id)], [null, null]);
  next.run("remove-provided", "korean"); next.run("add-provided", "korean"); next.run("apply-updates", undefined);
  assert.deepEqual([next.nicknameOf(theirs.id), next.nicknameOf(pro.id)], [theirs.nickname, pro.nickname]);
});

test("your ID spelled like one of a player in the lists does not make you that player", (t) => {
  const known = new KnownPlayers(folder(t), provided), pro = known.view().players.find((p) => p.source && p.names.length > 2)!;
  const me = known.setMe("Nick", [pro.names[0]], [], null);
  assert.notEqual(me, pro.id);
  assert.deepEqual([who(known, pro.names[0]), who(known, pro.names[1])], [[`Nick via ${pro.names[0]}`], [`${pro.nickname} via ${pro.names[1]}`]]);
});
