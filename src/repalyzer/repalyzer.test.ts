import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { KnownPlayers } from "../known-players/known-players.js";
import type { LivePlayer } from "../live/live-service.js";
import { RepalyzerApp } from "./app.js";
import { BarcodeNotes } from "./barcode-notes.js";
import { RepalyzerLists } from "./lists.js";
import { SavedReplays } from "./saved-replay.js";

const folder = (t: TestContext) => { const made = mkdtempSync(path.join(os.tmpdir(), "buddy-repalyzer-")); t.after(() => rmSync(made, { recursive: true })); return made; };
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

function apps(t: TestContext) {
  const root = folder(t), ownFolder = path.join(root, "own"), theirFolder = path.join(root, "Repalyzer"), theirFile = path.join(theirFolder, "known-players.json");
  mkdirSync(theirFolder);
  const empty = { schemaVersion: 1, initialized: true, players: [], groups: [] };
  const known = new KnownPlayers(path.join(ownFolder, "known-players.json"), path.resolve("data"));
  known.run("import", empty);
  let me: string | null = null, now = 1_000_000;
  // The Repalyzer's own store, as far as its file goes.
  const theirs = () => new KnownPlayers(theirFile, path.resolve("data"));
  const make = (on = false) => new RepalyzerLists(known, theirFolder, ownFolder, { get: () => me, set: (id) => { me = id; } }, on, () => now);
  return { known, theirs, theirFile, theirFolder, ownFolder, make, empty, me: () => me, setMe: (id: string) => { me = id; }, later: () => { now += 60_000; },
    names: (list: KnownPlayers) => list.view().players.map((p) => p.nickname).sort() };
}

test("players go to the Repalyzer and come from it, and its other settings in the file stay", (t) => {
  const a = apps(t), lists = a.make();
  assert.equal(lists.view().found, false);
  assert.throws(() => lists.get(), /Open it once/);
  writeFileSync(a.theirFile, JSON.stringify({ ...a.empty, initialized: false }));
  assert.throws(() => lists.send(), /first start/);
  writeFileSync(a.theirFile, JSON.stringify({ ...a.empty, updates: "applied", updatesVersion: "0123456789abcdef" }));
  a.theirs().run("upsert", { nickname: "There", names: ["t1"] });
  a.known.run("upsert", { nickname: "Here", names: ["h1"] });
  assert.deepEqual(lists.get(), { added: 1, changed: 0, removed: 0 });
  assert.deepEqual([a.names(a.known), a.names(a.theirs())], [["Here", "There"], ["There"]]);
  assert.deepEqual(lists.send(), { added: 1, changed: 0, removed: 0 });
  assert.deepEqual(a.names(a.theirs()), ["Here", "There"]);
  assert.equal(read(a.theirFile).updatesVersion, "0123456789abcdef");
  assert.equal(read(path.join(a.ownFolder, "repalyzer-known-players.before-sending.json")).players.length, 1, "the list as it was is kept");
});

test("kept the same: what changes in one app follows in the other, also while this one was closed, and also removals", (t) => {
  const a = apps(t);
  writeFileSync(a.theirFile, JSON.stringify(a.empty));
  const other = () => a.theirs();
  other().run("upsert", { nickname: "There", names: ["t1"] });
  a.known.run("upsert", { nickname: "Here", names: ["h1"] });
  const lists = a.make();
  lists.setSync(true);
  assert.deepEqual([a.names(a.known), a.names(other())], [["Here", "There"], ["Here", "There"]]);
  assert.equal(lists.sync(), false, "nothing to do");
  a.known.run("remove", a.known.view().players.find((p) => p.nickname === "There")!.id);
  assert.equal(lists.sync(), false);
  assert.deepEqual(a.names(other()), ["Here"]);
  other().run("upsert", { nickname: "Later", names: ["later1"] });
  other().run("remove", other().view().players.find((p) => p.nickname === "Here")!.id);
  assert.equal(a.make(true).sync(), true, "after a restart");
  assert.deepEqual([a.names(a.known), a.names(other())], [["Later"], ["Later"]]);
});

test("a missing or damaged list of the Repalyzer removes nobody here and is tried again", (t) => {
  const a = apps(t);
  writeFileSync(a.theirFile, JSON.stringify(a.empty));
  a.known.run("upsert", { nickname: "Here", names: ["h1"] });
  const lists = a.make();
  lists.setSync(true);
  const good = readFileSync(a.theirFile, "utf8");
  writeFileSync(a.theirFile, "{ half");
  assert.equal(lists.sync(), false);
  assert.ok(lists.view().error);
  assert.equal(readFileSync(a.theirFile, "utf8"), "{ half", "left as it is");
  rmSync(a.theirFile);
  a.later(); lists.sync();
  assert.match(lists.view().error!, /Open it once/);
  assert.deepEqual(a.names(a.known), ["Here"]);
  writeFileSync(a.theirFile, good);
  a.later(); lists.sync();
  assert.deepEqual([lists.view().error, a.names(a.known)], [null, ["Here"]]);
});

test("you are the same player in both, or who the Repalyzer says when this app does not know", (t) => {
  const a = apps(t);
  writeFileSync(a.theirFile, JSON.stringify(a.empty));
  a.theirs().run("upsert", { nickname: "Me there", names: ["mine"] });
  const there = a.theirs().view().players[0].id;
  writeFileSync(path.join(a.theirFolder, "settings.json"), JSON.stringify({ preferences: { thisIsMe: there } }));
  a.known.run("upsert", { nickname: "Me here", names: ["mine", "more"] });
  a.setMe(a.known.view().players[0].id);
  a.make().setSync(true);
  assert.equal(a.me(), there);
  assert.deepEqual(a.known.view().players.map((p) => p.names.sort()), [["mine", "more"]]);

  const b = apps(t);
  writeFileSync(b.theirFile, readFileSync(a.theirFile));
  writeFileSync(path.join(b.theirFolder, "settings.json"), JSON.stringify({ preferences: { thisIsMe: there } }));
  b.make().get();
  assert.equal(b.me(), there);
});

test("the replay of a game is the one that started right after its loading screen", async (t) => {
  const root = folder(t), at = Date.UTC(2026, 11, 15, 15, 4, 22), starts = new Map<string, number>();
  const save = (name: string, start: number, savedAt: number) => {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, name); utimesSync(file, savedAt / 1000, savedAt / 1000); starts.set(file, start);
    return file;
  };
  let reads = 0;
  const replays = new SavedReplays(root, async (file) => { reads += 1; const start = starts.get(file)!; if (Number.isNaN(start)) throw new Error("half written"); return start; });
  assert.equal(await replays.find(at), null);
  save("AutoSave/20261215/old.rep", at - 600_000, at - 1_000);
  save("AutoSave/20261215/previous.rep", at - 46_000, at + 1_000);
  save("AutoSave/20261215/next.rep", at + 75_000, at + 900_000);
  assert.equal(await replays.find(at), null);
  assert.equal(await replays.find(at), null);
  assert.equal(reads, 2, "each file is read once, and one saved before not at all");
  const last = save("LastReplay.rep", at + 12_000, at + 300_000);
  assert.equal(await replays.find(at), last, "AutoSave can be off");
  const half = save("AutoSave/20261216/mine.rep", NaN, at + 300_000);
  assert.equal(await replays.find(at), last);
  starts.set(half, at + 12_000);
  assert.equal(await replays.find(at), half);
});

test("a barcode is noted once per game with the account behind it; anyone else is not", (t) => {
  const file = path.join(folder(t), "barcodes.json"), notes = new BarcodeNotes(file);
  const opponent = (name: string, battleTag?: string, ...ids: string[]) => ({ name, gateway: 30, state: "ready", profile: { season: 1, buckets: [], battleTag, accounts: ids.map((toon) => ({ toon })) } }) as unknown as LivePlayer;
  notes.add(1, opponent("Plain", "Plain#1", "Plain"));
  notes.add(2, opponent("IlIl", undefined, "IlIl"));
  notes.add(3, { name: "IlIl", gateway: 30, state: "loading" });
  notes.add(4, opponent("IlIl", "Speedling#5678", "IlIl", "OverpoolOnly", "OverpoolOnly"));
  notes.add(4, opponent("IlIl", "Speedling#5678"));
  const expected = [{ at: 4, name: "IlIl", gateway: 30, battleTag: "Speedling#5678", ids: ["OverpoolOnly"] }];
  assert.deepEqual(read(file).games, expected);
  new BarcodeNotes(file).add(5, opponent("lllI", "Two#2"));
  assert.equal(read(file).games.length, 2, "kept from one start to the next");
});

test("the Repalyzer gets the replay as a program argument; when it is missing it says so", async () => {
  const started: unknown[] = [];
  const spawn = ((exe: string, args: string[]) => { started.push([exe, args]); const child = Object.assign(new EventEmitter(), { unref() {} }); setImmediate(() => child.emit("spawn")); return child; }) as never;
  const app = new RepalyzerApp(async () => ["C:\\missing\\Repalyzer.exe", process.execPath], spawn);
  await assert.rejects(app.open("C:\\a b.rep"), /not found/);
  await app.look();
  await app.open("C:\\a b.rep"); await app.open();
  assert.deepEqual(started, [[process.execPath, ["C:\\a b.rep"]], [process.execPath, []]]);
});

test("a list here that got lost removes nobody in the Repalyzer, and what it has comes back", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const how of ["deleted", "damaged", "deleted while the app runs", "damaged beyond repair, then imported"]) {
    const a = apps(t), file = path.join(a.ownFolder, "known-players.json");
    writeFileSync(a.theirFile, JSON.stringify(a.empty));
    a.make().setSync(true);
    for (const nickname of ["One", "Two", "Three"]) a.known.run("upsert", { nickname, names: [`${nickname}ID`] });
    let known = a.known, lists = a.make(true);
    lists.sync();
    assert.deepEqual(a.names(a.theirs()), ["One", "Three", "Two"]);
    if (how.startsWith("deleted")) rmSync(file); else writeFileSync(file, "{ half");
    if (how.includes("beyond")) rmSync(`${file}.backup`);
    if (how.includes("runs")) known.run("upsert", { nickname: "Four", names: ["FourID"] });
    else {
      known = new KnownPlayers(file, path.resolve("data"));
      lists = new RepalyzerLists(known, a.theirFolder, a.ownFolder, { get: () => null, set: () => {} }, true);
      if (how.includes("beyond")) known.run("import", a.empty);
    }
    lists.sync();
    for (const list of [known, a.theirs()]) for (const name of ["One", "Two", "Three"]) assert.ok(a.names(list).includes(name), `${how}: ${name}`);
    // From then on removals count again.
    known.run("remove", known.view().players.find((p) => p.nickname === "Two")!.id);
    lists.sync();
    assert.ok(!a.names(a.theirs()).includes("Two"), how);
  }
});
