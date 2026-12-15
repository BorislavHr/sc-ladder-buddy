import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromiumTimeToMs, decodeAddress, readCacheFolder, readEntries, type CacheEntry } from "./blockfile.js";
import { LiveTracker, ownIds, liveProfile, parseLiveKey } from "./live-tracker.js";
import { LiveService } from "./live-service.js";

const toChromium = (ms: number) => BigInt(ms) * 1000n + 11_644_473_600_000_000n;

/** A data_0 (rankings) and data_1 (entries) pair with the given keys, created and last used at the given times. */
function blockFiles(items: { key: string; created: number; used?: number; body?: { file: number; size: number } }[]): Map<number, Buffer> {
  const header = (entrySize: number, count: number) => {
    const b = Buffer.alloc(8192 + count * entrySize);
    b.writeUInt32LE(0xc104cac3, 0);
    b.writeUInt32LE(0x20000, 4);
    b.writeInt32LE(entrySize, 12);
    return b;
  };
  const data1 = header(256, items.length + 1);
  const data0 = header(36, items.length + 1);
  items.forEach((item, i) => {
    const at = 8192 + (i + 1) * 256; // Block 0 left empty, as a real file can have.
    const rankings = (0x8000_0000 | (1 << 28) | (0 << 16) | i) >>> 0;
    data1.writeUInt32LE(rankings, at + 8);
    data1.writeBigUInt64LE(toChromium(item.created), at + 24);
    data1.writeInt32LE(item.key.length, at + 32);
    data1.write(item.key, at + 96, "latin1");
    if (item.body) { data1.writeInt32LE(item.body.size, at + 44); data1.writeUInt32LE((0x8000_0000 | item.body.file) >>> 0, at + 60); }
    data0.writeBigUInt64LE(toChromium(item.used ?? item.created), 8192 + i * 36);
  });
  return new Map([[0, data0], [1, data1]]);
}

const page = (port: number, guid: number) => `http://127.0.0.1:${port}/gamedata/webui/dist/MatchmakingGameLoadingPanel/MatchmakingGameLoadingPanel.html?locale=enUS&port=${port}&guid=${guid}`;
const profileKey = (port: number, name: string, gw: number) => `http://127.0.0.1:${port}/web-api/v2/aurora-profile-by-toon/${encodeURIComponent(name)}/${gw}?request_flags=scr_mmgameloading`;

test("cache addresses and times decode as Chromium writes them", () => {
  assert.deepEqual(decodeAddress(0x9000_0005), { fileType: 1, blocks: 1, file: 0, start: 5 });
  assert.deepEqual(decodeAddress(0xa101_0010), { fileType: 2, blocks: 2, file: 1, start: 16 });
  assert.equal(decodeAddress(0x1000_0005), null, "not in use");
  assert.equal(decodeAddress(0x8000_0005), null, "a separate f_ file");
  assert.equal(chromiumTimeToMs(toChromium(1_765_000_000_000)), 1_765_000_000_000);
  assert.equal(chromiumTimeToMs(0n), 0);
});

test("entries are read with their key and last-used time; other files and torn entries are skipped", () => {
  const files = blockFiles([
    { key: page(65116, 4664), created: 1_000_000, used: 1_005_000 },
    { key: "http://example.invalid/other", created: 900_000 },
  ]);
  const all = readEntries(files, () => true);
  assert.deepEqual(all, [
    { key: page(65116, 4664), createdAt: 1_000_000, lastUsedAt: 1_005_000 },
    { key: "http://example.invalid/other", createdAt: 900_000, lastUsedAt: 900_000 },
  ]);
  assert.equal(readEntries(files, (key) => key.includes("127.0.0.1")).length, 1);
  // Without rankings, the creation time stands in; a file with another magic number is ignored.
  assert.equal(readEntries(new Map([[1, files.get(1)!]]), () => true)[0].lastUsedAt, 1_000_000);
  const broken = Buffer.from(files.get(1)!);
  broken.writeUInt32LE(0, 0);
  assert.deepEqual(readEntries(new Map([[0, files.get(0)!], [1, broken]]), () => true), []);
  // A key length running past the end of the file is skipped, not read.
  const torn = Buffer.from(files.get(1)!);
  torn.writeInt32LE(900, 8192 + 2 * 256 + 32);
  assert.equal(readEntries(new Map([[1, torn]]), () => true).length, 1);
});

test("a cache folder is read from data_0 and data_1, and a missing one gives nothing", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "scr-live-"));
  const files = blockFiles([{ key: profileKey(1, "A", 30), created: 5 }]);
  writeFileSync(path.join(folder, "data_0"), files.get(0)!);
  writeFileSync(path.join(folder, "data_1"), files.get(1)!);
  assert.equal(readCacheFolder(folder, () => true).length, 1);
  assert.deepEqual(readCacheFolder(path.join(folder, "missing"), () => true), []);
});

test("loading-screen keys are told apart from every other key", () => {
  assert.deepEqual(parseLiveKey(page(65116, 4664)), { kind: "loading", port: 65116, guid: "4664" });
  assert.deepEqual(parseLiveKey(profileKey(65116, "EBA_Gl_ZERGI", 30)), { kind: "profile", port: 65116, name: "EBA_Gl_ZERGI", gateway: 30 });
  assert.deepEqual(parseLiveKey(`1/0/_dk_x ${profileKey(5, "진화중", 30)}`), { kind: "profile", port: 5, name: "진화중", gateway: 30 });
  assert.equal(parseLiveKey("http://127.0.0.1:5/web-api/v2/aurora-profile-by-toon/A/30?request_flags=scr_profile"), null, "the app's own lookups");
  assert.equal(parseLiveKey("http://127.0.0.1:5/gamedata/webui/dist/MatchmakingGameLoadingPanel/MatchmakingGameLoadingPanel.js"), null);
  assert.equal(parseLiveKey(profileKey(5, "A", 30).replace("/A/", "/%E0%A4%A/")), null, "bad escapes");
});

test("a game is new when its loading page is used after the last one, and its players are the profiles around it", () => {
  const entry = (key: string, at: number): CacheEntry => ({ key, createdAt: at, lastUsedAt: at });
  const t0 = 10_000_000;
  const tracker = new LiveTracker();
  const current = () => tracker.game;
  // An old game when tracking starts is not shown.
  const old = [entry(page(7, 1), t0 - 600_000), entry(profileKey(7, "Me", 30), t0 - 599_000), entry(profileKey(7, "Old", 30), t0 - 599_000)];
  assert.equal(tracker.update(old, t0), false);
  assert.equal(current(), null);
  // A new game: the page, then the two profiles a second later (one of them only in the next read).
  const game = [...old, entry(page(7, 2), t0 + 1_000), entry(profileKey(7, "Me", 30), t0 + 2_000)];
  assert.equal(tracker.update(game, t0 + 2_000), true);
  assert.deepEqual(current()?.players, [{ name: "Me", gateway: 30 }]);
  const both = [...game, entry(profileKey(7, "Them", 11), t0 + 2_500)];
  assert.equal(tracker.update(both, t0 + 3_000), true);
  assert.deepEqual(current()?.players.map((p) => p.name), ["Me", "Them"]);
  assert.equal(tracker.update(both, t0 + 4_000), false, "nothing new");
  // Another SC:R session's profiles (another port) are not this game's.
  assert.equal(tracker.update([...both, entry(profileKey(8, "Else", 30), t0 + 2_000)], t0 + 5_000), false);
  // SC:R going through its whole cache uses past games' pages and profiles again: that is not a game.
  const firstId = current()?.id, later = t0 + 400_000;
  assert.equal(tracker.update(both.map((e) => ({ ...e, lastUsedAt: later })), later + 1_000), false);
  assert.equal(current()?.id, firstId);
  // A rematch has a page of its own; your profile is used again, not made again.
  const rematch = [...both.map((e) => (e.key === page(7, 2) ? e : { ...e, lastUsedAt: later + 11_000 })), entry(page(7, 3), later + 10_000)];
  assert.equal(tracker.update(rematch, later + 12_000), true);
  assert.notEqual(current()?.id, firstId);
  assert.deepEqual(current()?.players.map((p) => p.name).sort(), ["Me", "Old", "Them"].sort());
});

test("the ID you are logged in with is the one of the last matchmaking screen", () => {
  const own = (port: number, name: string, at: number): CacheEntry => ({ key: profileKey(port, name, 30).replace("scr_mmgameloading", "scr_mmtooninfo"), createdAt: 1, lastUsedAt: at });
  assert.deepEqual(ownIds([own(5, "Old", 10), own(6, "진화중", 30), { key: profileKey(6, "Them", 30), createdAt: 1, lastUsedAt: 50 }]), [{ port: 6, name: "진화중", gateway: 30 }, { port: 5, name: "Old", gateway: 30 }]);
});

test("a game already loading when tracking starts is shown", () => {
  const tracker = new LiveTracker();
  const at = 50_000_000;
  tracker.update([{ key: page(9, 3), createdAt: at, lastUsedAt: at }, { key: profileKey(9, "X", 20), createdAt: at, lastUsedAt: at + 500 }], at + 5_000);
  assert.deepEqual(tracker.game?.players, [{ name: "X", gateway: 20 }]);
});

const sampleProfile = {
  battle_tag: "Someone#1234",
  matchmaked_current_season: 20,
  matchmaked_current_season_buckets: [0, 1163, 1397, 1561, 1742, 2028, 2244, 9999],
  toons: [
    { toon: "Main", gateway_id: 30, guid: 1, games_last_week: 4 },
    { toon: "Smurf", gateway_id: 30, guid: 2, games_last_week: 30 },
    { toon: "Unused", gateway_id: 11, guid: 3, games_last_week: 0 },
    { toon: "LastSeason", gateway_id: 20, guid: 4, games_last_week: 0 },
  ],
  matchmaked_stats: [
    { toon_guid: 1, season_id: 20, game_mode_id: 1, rating: 2100, highest_rating: 2150, bucket: 6, wins: 30, losses: 20 },
    { toon_guid: 1, season_id: 19, game_mode_id: 1, rating: 2000, highest_rating: 2300, bucket: 6, wins: 50, losses: 40 },
    { toon_guid: 2, season_id: 20, game_mode_id: 1, rating: 1400, highest_rating: 1450, bucket: 3, wins: 3, losses: 1 },
    { toon_guid: 3, season_id: 20, game_mode_id: 1, rating: 1500, highest_rating: 1500, bucket: 0, wins: 0, losses: 0 },
    { toon_guid: 4, season_id: 19, game_mode_id: 1, rating: 1800, highest_rating: 1850, bucket: 5, wins: 9, losses: 9 },
    { toon_guid: 4, season_id: 18, game_mode_id: 1, rating: 2500, highest_rating: 2600, bucket: 7, wins: 9, losses: 9 },
    { toon_guid: 2, season_id: 20, game_mode_id: 2, rating: 3000, highest_rating: 3000, bucket: 7, wins: 9, losses: 9 },
  ],
};

test("accounts come best first from this season and last, without unplayed seasons or other modes", () => {
  const profile = liveProfile(sampleProfile);
  assert.equal(profile.battleTag, "Someone#1234");
  assert.equal(profile.season, 20);
  assert.deepEqual(profile.accounts.map((a) => [a.toon, a.best]), [["Main", 2300], ["LastSeason", 1850], ["Smurf", 1450], ["Unused", 0]]);
  assert.deepEqual(profile.accounts[0].current, { rating: 2100, peak: 2150, bucket: 6, wins: 30, losses: 20 });
  assert.equal(profile.accounts[1].current, null, "LastSeason has no game this season");
  assert.equal(profile.accounts[3].current, null, "a 1500 start with no games is not a result");
  assert.equal(profile.accounts[2].current?.rating, 1400, "the 1v1 result, not another mode");
  // The fields can also come under scr_profile; an empty or odd profile gives no accounts.
  assert.equal(liveProfile({ scr_profile: sampleProfile }).accounts.length, 4);
  assert.deepEqual(liveProfile({ toons: [] }), { season: null, buckets: [], accounts: [] });
  assert.deepEqual(liveProfile(null).accounts, []);
});

test("the service shows a game, loads each profile once, and says when the cache is stuck", async () => {
  let now = 100_000_000;
  let entries: CacheEntry[] = [{ key: "http://127.0.0.1:5000/gamedata/webui/dist/Main.html", createdAt: now, lastUsedAt: now }];
  const fetched: string[] = [];
  const folder = mkdtempSync(path.join(os.tmpdir(), "scr-live-"));
  let port: number | null = 5000;
  const service = new LiveService({
    folder,
    read: () => entries,
    fetchProfile: async (name) => { fetched.push(name); if (name === "Broken") throw new Error("SC:R said no"); return sampleProfile; },
    currentPort: () => port,
    isStarCraftRunning: async () => false,
    now: () => now,
  });
  service.tick();
  assert.equal(service.status().game, null);
  entries = [...entries, { key: page(5000, 1), createdAt: now + 1_000, lastUsedAt: now + 1_000 }, { key: profileKey(5000, "Them", 30), createdAt: now + 1_500, lastUsedAt: now + 1_500 }];
  now += 2_000;
  service.tick();
  service.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const status = service.status();
  assert.equal(status.game?.players[0].state, "ready");
  assert.equal(status.game?.players[0].profile?.accounts[0].toon, "Main");
  assert.deepEqual(fetched, ["Them"], "fetched once");
  assert.equal(status.cache.stuck, false);
  // SC:R restarted on another port and wrote nothing: stuck after 30 seconds.
  port = 6000;
  service.tick();
  now += 31_000;
  service.tick();
  assert.equal(service.status().cache.stuck, true);
  port = null;
  service.tick();
  assert.equal(service.status().cache.stuck, false, "not connected: nothing to compare");
});

test("a profile that fails is asked for again while its game is on the card, and your account is found without one", async (t) => {
  t.mock.method(console, "warn", () => {});
  let now = 100_000_000, works = false, asked = 0;
  const waits: Array<() => void> = [], settle = () => new Promise((resolve) => setImmediate(resolve)), next = async () => { waits.shift()?.(); await settle(); };
  const entries: CacheEntry[] = [{ key: page(5000, 1), createdAt: now, lastUsedAt: now }, { key: profileKey(5000, "Main", 30), createdAt: now, lastUsedAt: now }, { key: profileKey(5000, "Main", 30).replace("scr_mmgameloading", "scr_mmtooninfo"), createdAt: now, lastUsedAt: now }];
  const service = new LiveService({ folder: ".", read: () => entries, currentPort: () => 5000, isStarCraftRunning: async () => false, now: () => now, wait: () => new Promise((resolve) => { waits.push(resolve); }), fetchProfile: async () => { asked += 1; if (!works) throw new Error("HTTP 500"); return sampleProfile; } });
  service.tick(); await settle();
  const player = () => service.status().game!.players[0];
  assert.equal(player().state, "loading", "one failure is not shown");
  await next();
  assert.deepEqual([player().state, player().retrying, asked], ["error", true, 2]);
  assert.deepEqual(await service.ownAccount(), { name: "Main", gateway: 30, ids: [{ name: "Main", gateway: 30 }] });
  works = true; await next();
  assert.deepEqual([player().state, player().error, player().retrying], ["ready", undefined, undefined]);
  const account = await service.ownAccount();
  assert.deepEqual([account?.battleTag, account?.ids.length, service.status().game?.ownId?.name], ["Someone#1234", 4, "Main"]);
  // The next game: nobody asks for the last one's players any more.
  works = false; now += 600_000;
  entries.push({ key: page(5000, 2), createdAt: now, lastUsedAt: now }, { key: profileKey(5000, "Gone", 30), createdAt: now, lastUsedAt: now });
  service.tick(); await settle();
  now += 600_000; entries.push({ key: page(5000, 3), createdAt: now, lastUsedAt: now });
  service.tick();
  const before = asked; await next();
  assert.equal(asked, before);
});

test("the cache is renamed only while SC:R is closed, and never deleted", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "scr-live-"));
  const folder = path.join(root, "blizzard_browser_cache");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "data_1"), "x");
  let running = true;
  const service = new LiveService({ folder, fetchProfile: async () => ({}), currentPort: () => null, isStarCraftRunning: async () => running, now: () => Date.UTC(2026, 11, 14, 22, 0, 0) });
  const refused = await service.resetCache();
  assert.equal(refused.ok, false);
  assert.ok(existsSync(folder));
  running = false;
  const done = await service.resetCache();
  assert.deepEqual(done, { ok: true, renamedTo: `${folder}.old-20261214-220000` });
  assert.equal(existsSync(folder), false);
  assert.deepEqual(readdirSync(`${folder}.old-20261214-220000`), ["data_1"], "kept, with its files");
  assert.deepEqual(await service.resetCache(), { ok: true, renamedTo: null }, "nothing to rename");
});

test("a map's picture is the newest whole one in the cache, whichever session saved it", async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "scr-live-"));
  const bmp = (fill: number) => { const b = Buffer.alloc(60, fill); b.write("BM"); b.writeUInt32LE(b.length, 2); return b; };
  const hash = "88a748e7c4534054453d34613fdf1bd8", other = "621eca0daed21c7821130f421d637b8c", cut = "0a3ca05f1f014c9575ab17809c0930d0";
  const key = (port: number, md5: string) => `http://127.0.0.1:${port}/map-preview.bmp?hash=${md5}`;
  const bodies = [bmp(1), bmp(2), Buffer.from("Not Found"), bmp(4), bmp(5).subarray(0, 57)];
  bodies.forEach((body, i) => writeFileSync(path.join(folder, `f_${(i + 0x1a).toString(16).padStart(6, "0")}`), body));
  const files = blockFiles([[5000, hash], [5001, hash], [5002, hash], [5002, other], [5002, cut]].map(([port, md5], i) => ({
    key: key(port as number, md5 as string), created: 1_765_000_000_000 + i * 1_000, body: { file: i + 0x1a, size: i === 4 ? 60 : bodies[i].length },
  })));
  for (const [n, bytes] of files) writeFileSync(path.join(folder, `data_${n}`), bytes);
  const service = new LiveService({ folder, fetchProfile: async () => ({}), currentPort: () => null, isStarCraftRunning: async () => false });
  assert.deepEqual(await service.mapPicture(hash.toUpperCase()), bodies[1], "not the Not Found after it");
  assert.deepEqual(await service.mapPicture(other), bodies[3]);
  assert.equal(await service.mapPicture(cut), null, "still being written");
  assert.equal(await service.mapPicture("f".repeat(32)), null);
});
