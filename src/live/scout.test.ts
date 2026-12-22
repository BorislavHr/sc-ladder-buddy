import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { RankedHistoryMatch } from "../starcraft/api.js";
import { LiveTracker, liveProfile, parseLiveKey, type LiveProfile } from "./live-tracker.js";
import { chkTitle, ladderMapFolders, LadderMaps, mapKey } from "./map-title.js";
import { factsFromScrep, type ReplayFacts } from "./replay-facts.js";
import { historyGame, matchSides, pageJobs, resolveMatchup, scoutCard, type HistoryGame, type ScoutedGame } from "./scout.js";
import { ScoutService, type ScoutDependencies } from "./scout-service.js";
import { ScoutStore } from "./scout-store.js";

const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 15);
type P = [name: string, race: string, result: string];
/** A ladder history row; `listed` of its two players are listed, the game result always holds both. */
function match(id: string, a: P, b: P, map = "Radeon 1.2", listed = 2): RankedHistoryMatch {
  const game_result = { "": { attributes: { type: "none" }, result: "Undecided" }, ...Object.fromEntries([a, b].map(([name, race, result]) => [name, { attributes: { race, type: "player" }, result }])) };
  const players = [a, b].slice(0, listed).map(([name, race, result]) => ({ name, race, result }));
  return { matchId: id, mapTitle: map, players, raw: { players: players.map((p, i) => ({ [i]: { name: p.name, game_result } })) } } as unknown as RankedHistoryMatch;
}
const at = { season: 20, offset: 0, account: "Them", gateway: 30 };
const game = (id: string, race: string, foeRace: string, result: "Win" | "Loss", map = "Radeon 1.2", foe = "Foe", account = "Them"): HistoryGame =>
  historyGame(match(id, [account, race, result], [foe, foeRace, result === "Win" ? "Loss" : "Win"], map), new Set(["them", "alt"]), { ...at, account })!;
const facts = (seconds: number, days = 1): ScoutedGame => ({ seconds, playedAt: NOW - days * DAY, players: ["Them", "Foe"] });
const card = (history: HistoryGame[], scouted: Array<[string, ScoutedGame]> = [], extra: Partial<Parameters<typeof scoutCard>[0]> = {}) =>
  scoutCard({ history, scouted: new Map(scouted), matchup: { them: "Z", me: "P", confirmed: true }, map: "Radeon 1.2", myNames: new Set(["me", "myalt"]), now: NOW, ...extra });

test("a history row with one listed player still gives both, and only two-player games count", () => {
  const row = match("1", ["Them", "zerg", "Win"], ["Foe", "protoss", "Disconnect"], "Radeon 1.2", 1);
  assert.deepEqual(matchSides(row), [{ name: "Them", race: "Z", outcome: "win" }, { name: "Foe", race: "P", outcome: "loss" }]);
  assert.equal(historyGame(row, new Set(["them"]), at)?.foe.name, "Foe");
  assert.equal(historyGame({ ...row, players: [], raw: {} } as unknown as RankedHistoryMatch, new Set(["them"]), at), null);
});

test("history pages: this season first, newest pages first, the ID in the game first", () => {
  const stats = (games: number) => ({ rating: 1500, peak: 1500, bucket: 3, wins: games, losses: 0 });
  const profile: LiveProfile = { season: 20, buckets: [], accounts: [
    { toon: "Alt", gateway: 10, current: stats(60), previous: stats(10), best: 1, gamesLastWeek: 50 },
    { toon: "Them", gateway: 30, current: null, previous: null, best: 0, gamesLastWeek: 0 },
  ] };
  assert.deepEqual(pageJobs(profile, { name: "them", gateway: 30 }).map((j) => [j.toon, j.season, j.offset]), [["Them", 20, 0], ["Alt", 20, 0], ["Alt", 20, 100], ["Alt", 19, 0]]);
  assert.deepEqual(pageJobs({ ...profile, season: null }, { name: "them", gateway: 30 }), []);
});

test("the races of the loading screen go to the player who usually plays them", () => {
  const z = { P: 0, T: 1, Z: 30 }, p = { P: 20, T: 0, Z: 1 }, none = { P: 0, T: 0, Z: 0 };
  assert.deepEqual(resolveMatchup([], false, z, p), { them: "Z", me: "P", confirmed: false }, "a guess until the videos play");
  assert.deepEqual(resolveMatchup(["protoss", "zerg"], true, z, p), { them: "Z", me: "P", confirmed: true });
  assert.deepEqual(resolveMatchup(["protoss", "terran"], true, z, p), { them: "T", me: "P", confirmed: true }, "off-race");
  assert.deepEqual(resolveMatchup(["protoss"], true, z, p), { them: "P", me: "P", confirmed: true }, "a mirror");
  assert.equal(resolveMatchup(["protoss"], false, z, p).confirmed, false, "the second video may still come");
  assert.equal(resolveMatchup(["protoss", "zerg"], true, none, none).confirmed, false, "nothing to tell them apart");
  assert.deepEqual(resolveMatchup(["random", "protoss"], true, z, p), { them: null, me: "P", confirmed: false });
  const all = { P: 20, T: 18, Z: 22 }, t = { P: 0, T: 200, Z: 1 };
  assert.deepEqual(resolveMatchup(["random", "terran"], true, t, all), { them: "T", me: null, confirmed: true }, "you play Random");
  assert.deepEqual(resolveMatchup(["terran", "random"], true, all, t), { them: null, me: "T", confirmed: false }, "they do");
  assert.deepEqual(resolveMatchup(["random", "terran"], true, t, t), { them: null, me: null, confirmed: false }, "either of you");
  assert.deepEqual(resolveMatchup(["random"], true, all, all), { them: null, me: null, confirmed: false }, "both of you");
});

test("records count every ID of theirs in this matchup, and on this map", () => {
  const history = [game("1", "zerg", "protoss", "Win"), game("2", "zerg", "protoss", "Loss", "RADEON  1.2", "MyAlt", "Alt"), game("3", "zerg", "protoss", "Loss", "KnockOut 1.4"), game("4", "zerg", "terran", "Win", "Radeon 1.2", "Me")];
  const c = card(history);
  assert.deepEqual(c.history, { games: 4, matchup: { wins: 1, losses: 2 }, map: { wins: 1, losses: 1 } });
  assert.deepEqual(c.you, { all: { wins: 1, losses: 1 }, matchup: { wins: 1, losses: 0 }, map: { wins: 1, losses: 0 }, names: ["Alt", "Them"] });
  assert.equal(card(history, [], { map: null }).history.map, null, "an unknown map has no record");
  assert.equal(c.dodge, null, "nothing read yet");
});

test("dodges are short games they did not win, from the last 30 days; they do not count as lengths", () => {
  const history = ["a", "b", "c", "d", "e"].map((id, i) => game(id, "zerg", "protoss", i === 1 || i === 3 ? "Win" : "Loss"));
  const c = card(history, [["a", facts(5)], ["b", facts(8)], ["c", facts(600)], ["d", facts(700)], ["e", facts(5, 40)]]);
  assert.deepEqual(c.dodge, { dodged: 1, games: 4 }, "b was left by the other player, e is too old");
  assert.deepEqual(c.length?.mid, { wins: 1, losses: 1 });
});

test("early or late is said only with enough games and a clear gap; off-race only when the race is certain", () => {
  const history = Array.from({ length: 12 }, (_, i) => game(String(i), "zerg", "protoss", i < 5 || i === 11 ? "Win" : "Loss"));
  const scouted = history.map((g, i): [string, ScoutedGame] => [g.matchId, facts(i < 6 ? 300 : 1200)]);
  assert.equal(card(history, scouted).length?.leans, "early");
  assert.equal(card(history, scouted.slice(0, 8)).length?.leans, null, "two long games say nothing");
  assert.equal(card(history).offRace, null);
  assert.equal(card(history, [], { matchup: { them: "T", me: "P", confirmed: true } }).offRace?.usual, "Z");
  assert.equal(card(history, [], { matchup: { them: "T", me: "P", confirmed: false } }).offRace, null);
});

test("of a replay only the length and the two players are taken", () => {
  const player = (Name: string, more = {}) => ({ Name, Race: { Name: "Zerg" }, Type: { Name: "Human" }, ...more });
  const report = (...Players: unknown[]) => ({ Header: { Frames: 14_286, Players }, Other: { more: 1 } });
  assert.deepEqual(factsFromScrep(report(player("Them"), player("Foe"), player("Caster", { Observer: true }))), { seconds: 600, players: ["Them", "Foe"] });
  assert.equal(factsFromScrep(report(player("Them"))), null);
  assert.equal(factsFromScrep(null), null);
});

test("map names compare without codes, case or spaces, and are read from the scenario", () => {
  assert.equal(mapKey("\u0007Octagon \u0005SE 2.0"), mapKey("(4)OctagonSE2.0"));
  assert.notEqual(mapKey("KnockOut 1.4"), mapKey("KnockOut 14"));
  const section = (name: string, body: Buffer) => { const head = Buffer.alloc(8); head.write(name, 0, "latin1"); head.writeInt32LE(body.length, 4); return Buffer.concat([head, body]); };
  const strings = Buffer.concat([Buffer.from([1, 0, 4, 0]), Buffer.from("\u0006투혼 1.4\0", "utf8")]);
  assert.equal(chkTitle(Buffer.concat([section("SPRP", Buffer.from([1, 0, 0, 0])), section("STR ", strings)])), "투혼 1.4");
  assert.equal(chkTitle(Buffer.from("not a scenario")), null);
});

test("a ladder map is found by its MD5; one that cannot be opened is called by its file name", async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "scr-maps-"));
  writeFileSync(path.join(folder, "(4)Some_Map 1.0.scx"), "x");
  const maps = new LadderMaps([path.join(folder, "missing"), folder]);
  assert.equal(await maps.titleOf("9DD4E461268C8034F5C8564E155C67A6"), "Some Map 1.0");
  assert.equal(await maps.titleOf("0".repeat(32)), null);
});

test("the loading screen's map and races are read from the cache", () => {
  const base = "http://127.0.0.1:7", page = `${base}/gamedata/webui/dist/MatchmakingGameLoadingPanel/MatchmakingGameLoadingPanel.html?guid=1`;
  const hash = "3185261ac6fdc4eb5be2766976f56bc2", video = (race: string) => `${base}/gamedata/webui/dist/lib/images/${race}.webm`;
  assert.deepEqual(parseLiveKey(`${base}/map-preview.bmp?hash=${hash}`), { kind: "map", port: 7, hash });
  assert.deepEqual(parseLiveKey(video("carbot_zerg")), { kind: "race", port: 7, race: "zerg" });
  const t = 10_000_000, e = (key: string, ms: number) => ({ key, createdAt: ms, lastUsedAt: ms });
  const tracker = new LiveTracker();
  const first = [e(`${base}/map-preview.bmp?hash=${"a".repeat(32)}`, t - 9_000), e(video("terran"), t - 60_000), e(page, t), e(`${base}/map-preview.bmp?hash=${hash}`, t + 50)];
  tracker.update(first, t + 500);
  assert.deepEqual([tracker.game?.mapHash, tracker.game?.races], [hash, []], "the last game's video does not count");
  tracker.update([...first, e(video("protoss"), t + 6_000)], t + 6_100);
  assert.deepEqual([tracker.game?.races, tracker.game?.racesSettled], [["protoss"], false]);
  tracker.update([...first, e(video("protoss"), t + 6_000)], t + 7_700);
  assert.equal(tracker.game?.racesSettled, true, "a mirror");
  assert.equal(liveProfile({ country_code: "KOR" }).country, "KOR");
});

test("only a short record per game is kept, and the oldest go past the limit", () => {
  const store = new ScoutStore(":memory:", 2);
  store.save([["old", facts(300, 9)], ["mid", facts(300, 5)]]);
  store.save([["new", facts(301)]]);
  assert.equal(store.count(), 2);
  assert.equal(store.get("old"), null);
  assert.deepEqual(store.get("new"), facts(301));
  store.close();
});

test("an older file is brought to the new form once; what is not needed is gone from it", () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "scr-scout-")), "scouted-games.sqlite");
  new ScoutStore(file).close();
  const old = new DatabaseSync(file);
  const { playedAt, seconds, players } = facts(300);
  old.prepare("INSERT INTO scouted_games VALUES(?,?,?)").run("a", playedAt, JSON.stringify({ seconds, players: players.map((name) => ({ name, extra: "not needed" })) }));
  old.exec("PRAGMA user_version=0"); old.close();
  const store = new ScoutStore(file);
  assert.deepEqual(store.get("a"), facts(300));
  store.close();
  assert.ok(!readFileSync(file).includes("not needed"), "the old text is still in the file");
});

/** A service over made-up history; `age` gives each match's days. */
function service(rows: RankedHistoryMatch[], age: (id: string) => number, extra: Partial<ScoutDependencies> = {}) {
  const calls = { uploads: [] as string[], downloads: 0, parsing: 0, mostParsing: 0 };
  const deps: ScoutDependencies = {
    history: async (toon) => (toon === "Them" ? rows : [match("mine", ["Me", "protoss", "Win"], ["X", "zerg", "Loss"])]),
    uploads: async (id) => { calls.uploads.push(id); return [{ createTime: (NOW - age(id) * DAY) / 1000, url: `https://x/${id}` }]; },
    download: async (url) => { calls.downloads += 1; return new TextEncoder().encode(url.split("/").at(-1)); },
    facts: async (bytes): Promise<ReplayFacts> => {
      calls.parsing += 1; calls.mostParsing = Math.max(calls.mostParsing, calls.parsing);
      await new Promise((r) => setTimeout(r, 1));
      calls.parsing -= 1;
      const { playedAt: _, ...rest } = facts(new TextDecoder().decode(bytes).endsWith("0") ? 5 : 600);
      return rest;
    },
    mapTitle: async () => "Radeon 1.2", store: null, now: () => NOW, ...extra,
  };
  const account = (toon: string, games: number) => ({ toon, gateway: 30, current: { rating: 1, peak: 1, bucket: 1, wins: games, losses: 0 }, previous: null, best: 1, gamesLastWeek: 1 });
  const request = { gameId: "g", name: "Them", gateway: 30, profile: { season: 20, buckets: [], accounts: [account("Them", 40)] }, me: { name: "Me", gateway: 30, profile: { season: 20, buckets: [], accounts: [account("Me", 5)] } } };
  return { scout: new ScoutService(deps), request, calls };
}
const signals = { mapHash: "a".repeat(32), races: ["zerg", "protoss"], racesSettled: true };
const until = async (done: () => boolean) => { for (let i = 0; i < 500 && !done(); i += 1) await new Promise((r) => setTimeout(r, 5)); assert.ok(done()); };

test("the card fills in: records, then replays of this matchup only, parsed one at a time", async () => {
  const rows = [...Array.from({ length: 20 }, (_, i) => match(`z${i}`, ["Them", "zerg", "Loss"], ["Foe", "protoss", "Win"])), match("t1", ["Them", "zerg", "Win"], ["Foe", "terran", "Loss"])];
  const { scout, request, calls } = service(rows, () => 1);
  const first = scout.status(request, signals);
  assert.equal(first.state, "history");
  await until(() => scout.status(request, signals).state === "done");
  const done = scout.status(request, signals);
  assert.deepEqual(done.history.map, { wins: 0, losses: 20 });
  assert.deepEqual(done.dodge, { dodged: 2, games: 20 });
  assert.deepEqual(done.length?.mid, { wins: 0, losses: 18 });
  assert.ok(!calls.uploads.includes("t1"), "another matchup is not downloaded");
  assert.equal(calls.mostParsing, 1);
});

test("replays StarCraft has deleted are not downloaded, saved games are not read again, and a new game stops the work", async () => {
  const rows = Array.from({ length: 40 }, (_, i) => match(`z${i}`, ["Them", "zerg", "Loss"], ["Foe", "protoss", "Win"]));
  const old = service(rows, () => 60);
  old.scout.status(old.request, signals);
  await until(() => old.scout.status(old.request, signals).state === "done");
  assert.equal(old.calls.downloads, 0);
  assert.ok(old.calls.uploads.length < 20, `stopped looking after ${old.calls.uploads.length}`);

  const store = new ScoutStore(":memory:");
  const one = service(rows, () => 1, { store });
  one.scout.status(one.request, signals);
  await until(() => one.scout.status(one.request, signals).state === "done");
  const again = service(rows, () => 1, { store });
  again.scout.status(again.request, signals);
  await until(() => again.scout.status(again.request, signals).state === "done");
  assert.equal(again.calls.uploads.length, 0, "a rematch needs no downloads");
  assert.equal(again.scout.status(again.request, signals).dodge?.games, 40);

  const left = service(rows, () => 1);
  left.scout.status(left.request, signals);
  left.scout.stopOthers(null);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(left.calls.downloads, 0);
});

test("an old ID of the same name on another server does not hide the recent games", async () => {
  const played = (server: number, offset: number) => Array.from({ length: 50 }, (_, i) => match(`${server}-${offset}-${i}x`, ["Them", "zerg", "Win"], ["Foe", "protoss", "Loss"]));
  const { scout, request } = service([], (id) => (id.startsWith("10-") ? 45 : 5), { history: async (toon, gateway, _season, offset) => (toon === "Them" ? played(gateway, offset) : []) });
  request.profile.accounts = [{ ...request.profile.accounts[0], current: { rating: 1, peak: 1, bucket: 1, wins: 50, losses: 50 } }, { ...request.profile.accounts[0], gateway: 10, current: { rating: 1, peak: 1, bucket: 1, wins: 50, losses: 0 } }];
  scout.status(request, signals);
  await until(() => scout.status(request, signals).state === "done");
  assert.equal(scout.status(request, signals).dodge?.games, 100);
});

test("what cannot be read is tried once more, then counted and logged without names", async (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const rows = Array.from({ length: 10 }, (_, i) => match(`z${i + 1}x`, ["Them", "zerg", "Loss"], ["Foe", "protoss", "Win"]));
  const asked = new Map<string, number>(), again = (key: string) => { asked.set(key, (asked.get(key) ?? 0) + 1); return asked.get(key)!; };
  const { scout, request } = service(rows, () => 1, {
    wait: async () => {},
    history: async (toon, _gateway, _season, offset) => { if (toon !== "Them") return []; if (offset === 100) throw new Error("HTTP 500 Internal: Them"); if (again("page") === 1) throw new Error("HTTP 503"); return rows; },
    uploads: async (id) => { if (id === "z1x" || (id === "z2x" && again(id) === 1)) throw new Error("HTTP 503 Busy: Them"); return [{ createTime: (NOW - DAY) / 1000, url: `https://x/${id}` }]; },
  });
  request.profile.accounts[0].current = { rating: 1, peak: 1, bucket: 1, wins: 40, losses: 40 };
  scout.status(request, signals);
  await until(() => scout.status(request, signals).state === "done");
  const done = scout.status(request, signals);
  assert.deepEqual([done.missing, done.dodge?.games, done.history.games], [{ history: 1, replays: 1 }, 9, 10]);
  assert.equal(warned.mock.callCount(), 1);
  assert.match(String(warned.mock.calls[0].arguments[0]), /1 history pages, 1 replays \(HTTP \d+\)$/);
});

test("when nothing of their history comes, the card says so and starts again", async (t) => {
  t.mock.method(console, "warn", () => {});
  let works = false, go = () => {};
  const { scout, request } = service([], () => 1, {
    wait: (ms) => (ms < 5_000 ? Promise.resolve() : new Promise((resolve) => { go = resolve; })),
    history: async (toon) => { if (!works) throw new Error("no answer"); return [toon === "Them" ? match("z1x", ["Them", "zerg", "Win"], ["Foe", "protoss", "Loss"]) : match("mine", ["Me", "protoss", "Win"], ["X", "zerg", "Loss"])]; },
  });
  scout.status(request, signals);
  await until(() => scout.status(request, signals).state === "error");
  assert.deepEqual([scout.status(request, signals).error, scout.status(request, signals).retrying], ["something unexpected went wrong", true]);
  works = true; go();
  await until(() => scout.status(request, signals).state === "done");
  const done = scout.status(request, signals);
  assert.deepEqual([done.error, done.missing, done.history.games], [undefined, { history: 0, replays: 0 }, 1]);
});

test("a wrong race guess is corrected when the loading screen tells the races", async () => {
  const rows = [...Array.from({ length: 9 }, (_, i) => match(`z${i}`, ["Them", "zerg", "Loss"], ["Foe", "protoss", "Win"])), ...Array.from({ length: 3 }, (_, i) => match(`t${i}`, ["Them", "terran", "Win"], ["Foe", "protoss", "Loss"]))];
  const { scout, request, calls } = service(rows, () => 1);
  scout.status(request, { mapHash: null, races: [], racesSettled: false });
  await until(() => calls.uploads.length === 9);
  const late = { mapHash: null, races: ["terran", "protoss"], racesSettled: true };
  assert.equal(scout.status(request, late).matchup.them, "T");
  await until(() => scout.status(request, late).state === "done");
  assert.equal(calls.uploads.length, 12);
  assert.equal(scout.status(request, late).offRace?.usual, "Z");
});

test("dodges in their other matchups are read too, at most 20 games of each, and kept apart from this one", async () => {
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => match(`z${i + 1}x`, ["Them", "zerg", "Win"], ["Foe", "protoss", "Loss"])),
    ...Array.from({ length: 30 }, (_, i) => match(`m${i}${i % 2}`, ["Them", "zerg", "Loss"], ["Foe", "zerg", "Win"])),
    ...Array.from({ length: 4 }, (_, i) => match(`t${i}`, ["Them", "zerg", "Loss"], ["Foe", "terran", "Win"])),
  ];
  const { scout, request, calls } = service(rows, () => 1);
  scout.status(request, signals);
  await until(() => scout.status(request, signals).state === "done");
  const done = scout.status(request, signals);
  assert.deepEqual(done.dodge, { dodged: 0, games: 30 });
  assert.deepEqual(done.dodgeElsewhere, [{ them: "Z", foe: "Z", dodged: 10, games: 20 }]);
  assert.ok(calls.uploads.slice(0, 16).every((id) => id.startsWith("z")), "this matchup comes first");
  assert.ok(!calls.uploads.some((id) => id.startsWith("t")), "a matchup they hardly play is not read");
  assert.deepEqual(done.length?.mid, { wins: 30, losses: 0 });
});

test("ladder maps are looked for where Windows says Documents is, then in the usual places, each once", (t) => {
  const before = process.env.SCR_LADDER_MAPS_DIR;
  delete process.env.SCR_LADDER_MAPS_DIR;
  t.after(() => { if (before !== undefined) process.env.SCR_LADDER_MAPS_DIR = before; });
  const home = path.join("C:", "Users", "me"), ladder = (...parts: string[]) => path.join(...parts, "StarCraft", "Maps", "ladder");
  const moved = path.join("D:", "My files");
  assert.deepEqual(ladderMapFolders(moved, home, path.join(home, "OneDrive")), [ladder(moved), ladder(home, "Documents"), ladder(home, "OneDrive", "Documents")]);
  assert.deepEqual(ladderMapFolders(path.join(home, "Documents"), home, ""), [ladder(home, "Documents")]);
});

test("a damaged file of scouted games is put aside and a new one works, also at the next start", (t) => {
  t.mock.method(console, "warn", () => {});
  const folder = mkdtempSync(path.join(os.tmpdir(), "buddy-scouted-")), file = path.join(folder, "scouted-games.sqlite");
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(file, "x".repeat(5_000));
  const store = new ScoutStore(file);
  store.save([["one", { seconds: 600, players: ["A", "B"], playedAt: 1 }]]);
  store.close();
  const again = new ScoutStore(file);
  assert.equal(again.count(), 1);
  again.close();
  assert.equal(readFileSync(`${file}.corrupt`, "utf8"), "x".repeat(5_000));
});
