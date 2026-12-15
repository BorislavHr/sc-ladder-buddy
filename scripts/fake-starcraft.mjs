// A stand-in for StarCraft: Remastered, for the demo and the window check: its local API with made-up players, its browser
// cache and one ladder map, all in a temporary folder. The app itself runs unchanged against it.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { ScoutStore } from "../dist/live/scout-store.js";

const SEASON = 20, DAY = 86_400_000;
const ME = "YourID", THEM = "xSpeedlingx";
const stat = (guid, season, rating, peak, bucket, wins, losses) => ({ toon_guid: guid, season_id: season, game_mode_id: 1, rating, highest_rating: peak, bucket, wins, losses });
const PROFILES = {
  [ME]: {
    battle_tag: "You#1234", country_code: "BGR", toons: [{ toon: ME, gateway_id: 20, guid: 1, games_last_week: 21 }],
    matchmaked_stats: [stat(1, SEASON, 1764, 1802, 5, 88, 80), stat(1, SEASON - 1, 1710, 1790, 4, 120, 118)],
  },
  [THEM]: {
    battle_tag: "Speedling#5678", country_code: "KOR",
    toons: ["OverpoolOnly", THEM, "IlIlIlIlIl", "mutaONmuta", "LurkerEgg", "ScourgePair", "zzOldAccount"].map((toon, i) => ({ toon, gateway_id: i % 3 ? 30 : 10, guid: i + 10, games_last_week: [12, 64, 0, 7, 0, 0, 0][i] })),
    matchmaked_stats: [
      stat(10, SEASON, 2188, 2263, 6, 71, 40), stat(10, SEASON - 1, 2301, 2340, 7, 160, 98), stat(11, SEASON, 1815, 1932, 5, 49, 45),
      stat(12, SEASON - 1, 2020, 2101, 5, 33, 30), stat(13, SEASON, 1702, 1777, 4, 18, 17), stat(13, SEASON - 1, 1690, 1755, 4, 41, 45),
      stat(14, SEASON, 1450, 1612, 3, 3, 1), stat(15, SEASON - 1, 1388, 1420, 2, 12, 19),
    ],
  },
};
const common = { matchmaked_current_season: SEASON, matchmaked_current_season_buckets: [0, 1163, 1397, 1561, 1742, 2028, 2244, 9999] };

/** Their ladder games: [id, their race, foe, foe's race, result, map, seconds]. */
function games() {
  const list = [], maps = ["Radeon 1.2", "KnockOut 1.4", "Octagon SE 2.0"];
  const add = (count, foeRace, kind, map) => {
    for (let i = 0; i < count; i += 1) {
      const n = list.length, dodged = kind.dodged?.(i) ?? false;
      list.push({
        id: `DEMO-${n}`, race: "zerg", foeRace, foe: n % 17 === 3 ? ME : `Foe${n}`, result: dodged ? "Loss" : i % kind.loseEvery === 0 ? "Loss" : "Win", map: map ?? maps[n % 3],
        seconds: dodged ? 9 : 420 + ((n * 97) % 800), days: 1 + (n % 26),
      });
    }
  };
  add(9, "protoss", { loseEvery: 3 }, maps[0]);
  add(5, "protoss", { loseEvery: 2 });
  add(4, "protoss", { loseEvery: 4 }, maps[0]);
  add(3, "protoss", { loseEvery: 2 });
  add(22, "zerg", { loseEvery: 2, dodged: (i) => i % 2 === 0 });
  add(12, "terran", { loseEvery: 3 });
  return list;
}
const historyRow = (game, name) => {
  const side = (race, result) => ({ attributes: { race, type: "player" }, result });
  const game_result = { "": { attributes: { type: "none" }, result: "Undecided" }, [name]: side(game.race, game.result), [game.foe]: side(game.foeRace, game.result === "Win" ? "Loss" : "Win") };
  const info = { attributes: { map_name: game.map }, name: "" };
  return { [game.id]: { match_created: "18446744073709551615", players: [name, game.foe].map((n, i) => ({ [i]: { name: n, game_result, game_info: info } })) } };
};

/** A made-up map picture, as the game gives it: a 24-bit BMP. */
function mapPicture(size = 512) {
  const b = Buffer.alloc(54 + size * size * 3);
  b.write("BM"); b.writeUInt32LE(b.length, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(size, 18); b.writeInt32LE(size, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28);
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const dx = Math.abs(x - size / 2), dy = Math.abs(y - size / 2), base = dx > 150 && dy > 150;
    const start = Math.abs(dx - 215) < 9 && Math.abs(dy - 215) < 9, ridge = Math.abs(dx + dy - 200) < 14;
    const [red, green, blue] = start ? [244, 4, 4] : base ? [112, 108, 100] : ridge ? [66, 60, 48] : (x >> 4) + (y >> 4) & 1 ? [52, 66, 44] : [46, 60, 40];
    b.set([blue, green, red], 54 + (y * size + x) * 3);
  }
  return b;
}

/** The two files of Chromium's block-file cache that the app reads, holding these keys; a third item is a response kept in a file of its own. */
export function writeCache(folder, entries) {
  const header = (size, count) => { const b = Buffer.alloc(8192 + (count + 1) * size); b.writeUInt32LE(0xc104cac3, 0); b.writeUInt32LE(0x20000, 4); b.writeInt32LE(size, 12); return b; };
  const time = (ms) => BigInt(Math.round(ms)) * 1000n + 11_644_473_600_000_000n;
  const data0 = header(36, entries.length), data1 = header(256, entries.length);
  entries.forEach(([key, ms, body], i) => {
    const at = 8192 + i * 256;
    if (body) {
      writeFileSync(path.join(folder, `f_${(i + 1).toString(16).padStart(6, "0")}`), body);
      data1.writeInt32LE(body.length, at + 44); data1.writeUInt32LE((0x8000_0000 | (i + 1)) >>> 0, at + 60);
    }
    data1.writeUInt32LE((0x9000_0000 | i) >>> 0, at + 8); data1.writeBigUInt64LE(time(ms), at + 24); data1.writeInt32LE(key.length, at + 32); data1.write(key, at + 96, "latin1");
    data0.writeBigUInt64LE(time(ms), 8192 + i * 36);
  });
  writeFileSync(path.join(folder, "data_0"), data0); writeFileSync(path.join(folder, "data_1"), data1);
}

export async function startFakeStarCraft({ knowsYou }) {
  const root = mkdtempSync(path.join(os.tmpdir(), "sc-ladder-buddy-demo-"));
  const folder = (name) => { const f = path.join(root, name); mkdirSync(f); return f; };
  const cache = folder("cache"), maps = folder("maps"), data = folder("data");
  const map = Buffer.from("not a real map: the app then uses the file's name");
  writeFileSync(path.join(maps, "(4)Radeon 1.2.scx"), map);
  if (knowsYou) writeFileSync(path.join(data, "settings.json"), JSON.stringify({ self: [`20|${ME.toLowerCase()}`] }));
  const played = games();
  // As if these replays had been read in earlier games: the demo has no replay files.
  const store = new ScoutStore(path.join(data, "scouted-games.sqlite"));
  store.save(played.map((g) => [g.id, { seconds: g.seconds, playedAt: Date.now() - g.days * DAY, players: [THEM, g.foe] }]));
  store.close();

  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://127.0.0.1"), parts = pathname.split("/").map(decodeURIComponent);
    const answer = (value) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); };
    if (pathname === "/web-api/v1/gateway") return answer({ 20: { name: "Europe", region: "eu" } });
    if (parts[3] === "aurora-profile-by-toon") return setTimeout(() => answer({ ...common, toons: [], matchmaked_stats: [], ...PROFILES[parts[4]] }), 700);
    if (parts[3] === "matchmaker-gameinfo-by-toon") {
      const first = searchParams.get("offset") === "0" && Number(parts[7]) === SEASON;
      const rows = !first ? [] : parts[4] === THEM ? played.map((g) => historyRow(g, THEM)) : parts[4] === ME ? Array.from({ length: 12 }, (_, i) => historyRow({ id: `MINE-${i}`, race: "protoss", foeRace: "terran", foe: `Other${i}`, result: "Win", map: "Radeon 1.2" }, ME)) : [];
      return setTimeout(() => answer(rows), 900);
    }
    response.statusCode = 404; response.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address(), base = `http://127.0.0.1:${port}`;
  const entries = [[`${base}/gamedata/webui/dist/Main/Main.html`, Date.now()]];
  writeCache(cache, entries);
  let stopped = false;
  const picture = mapPicture();
  const add = (...keys) => { if (stopped) return; for (const key of keys) entries.push([base + key, Date.now(), key.startsWith("/map-preview.bmp") ? picture : undefined]); writeCache(cache, entries); };
  return {
    root, port, me: ME, them: THEM,
    env: { SC_LADDER_BUDDY_DATA_DIR: data, SCR_BROWSER_CACHE_DIR: cache, SCR_LADDER_MAPS_DIR: maps, SCR_API_PORT: String(port) },
    /** What opening the matchmaking screen leaves: the ID you are logged in with. */
    openMatchmaking() { add(`/web-api/v2/aurora-profile-by-toon/${ME}/20?request_flags=scr_mmtooninfo`); },
    /** What the loading screen leaves in the cache, in its order: page and map, the players, then the races. */
    async loadGame(wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
      const image = createHash("md5").update(map).digest("hex");
      add(`/gamedata/webui/dist/MatchmakingGameLoadingPanel/MatchmakingGameLoadingPanel.html?port=${port}&guid=1`, `/map-preview.bmp?hash=${image}`);
      await wait(1_000);
      add(...[[ME, 20], [THEM, 30]].map(([name, gateway]) => `/web-api/v2/aurora-profile-by-toon/${name}/${gateway}?request_flags=scr_mmgameloading`));
      await wait(5_000);
      add("/gamedata/webui/dist/lib/images/protoss.webm", "/gamedata/webui/dist/lib/images/zerg.webm");
    },
    stop() { stopped = true; server.close(); server.closeAllConnections(); try { rmSync(root, { recursive: true, force: true }); } catch { /* left for Windows to clean up */ } },
  };
}
