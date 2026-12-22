import assert from "node:assert/strict";
import test from "node:test";
import { Buddy, type BuddyState } from "./buddy.js";
import type { KnownMatch } from "./known-players/known-players.js";
import type { CacheEntry } from "./live/blockfile.js";
import { LiveService } from "./live/live-service.js";
import type { ScoutRequest, ScoutStatus } from "./live/scout-service.js";
import type { Settings } from "./settings.js";
import { StarCraftApiError } from "./starcraft/api.js";

const base = "http://127.0.0.1:5000";
const settle = () => new Promise((resolve) => setImmediate(resolve));

type Person = { id: string; nickname: string; note: string; names: string[] };
const person = (id: string, ...names: string[]): Person => ({ id, nickname: id, note: "", names });

/** A Buddy over made-up games. ids: every ID of each Battle.net account, the key being any one of them. */
function setup(options: { self?: string[]; knownMe?: string; people?: Person[]; accounts?: string[][]; connection?: () => Promise<unknown>; starCraftRuns?: boolean; loggedIn?: string; broken?: string[]; wait?: () => Promise<void>; /** Every Known Player is found by a barcode alone. */ uncertain?: boolean } = {}) {
  let now = 100_000_000, guid = 0;
  const entries: CacheEntry[] = [{ key: `${base}/x`, createdAt: now, lastUsedAt: now }];
  if (options.loggedIn) entries.push({ key: `${base}/web-api/v2/aurora-profile-by-toon/${options.loggedIn}/30?request_flags=scr_mmtooninfo`, createdAt: now, lastUsedAt: now });
  const accounts = options.accounts ?? [["Me", "MyAlt"], ["Them", "Smurf"], ["Other"]];
  const settings: Settings = { tracking: true, self: options.self ?? [], knownMe: options.knownMe ?? null, previousPlayers: [], setupDone: false, sound: true, openWithStarCraft: false, repalyzer: true, syncPlayers: false, textSize: 100 };
  const people = options.people ?? [];
  const scouted: ScoutRequest[] = [], stopped: Array<string | null> = [], states: BuddyState[] = [];
  let scoutState: ScoutStatus["state"] = "history", replay: string | null = null;
  const opened: Array<string | undefined> = [], looked: number[] = [], noted: Array<[number, string]> = [];
  const live = new LiveService({
    folder: ".", read: () => entries, currentPort: () => 5000, isStarCraftRunning: async () => options.starCraftRuns ?? false, now: () => now,
    wait: options.wait ?? (async () => {}),
    fetchProfile: async (name) => { if (options.broken?.includes(name)) throw new Error("HTTP 500"); return ({ matchmaked_current_season: 20, toons: (accounts.find((ids) => ids.includes(name)) ?? [name]).map((toon, i) => ({ toon, gateway_id: 30, guid: i })) }); },
  });
  const buddy = new Buddy({
    live, settings: { value: settings, save: (changes) => { Object.assign(settings, changes); } },
    scouts: { status: (request) => { scouted.push(request); return { state: scoutState } as ScoutStatus; }, stopOthers: (id) => { stopped.push(id); } },
    known: {
      newLists: false,
      nicknameOf: (id) => people.find((p) => p.id === id)?.nickname ?? null,
      setMe: (nickname, account, others) => { people.push({ ...person(nickname, ...account, ...others) }); return nickname; },
      find: (ids) => people.flatMap((p): KnownMatch[] => { const via = ids.find((id) => p.names.includes(id)); return via ? [{ player: { ...p, group: null, createdAt: 0, updatedAt: 0 }, via, ...(options.uncertain ? { uncertain: true as const } : {}) }] : []; }),
    },
    repalyzer: {
      app: { installed: true, look: async () => {}, open: async (file) => { opened.push(file); } },
      replays: { find: async (at) => { looked.push(at); return replay; } },
      barcodes: { add: (at, player) => { noted.push([at, player.name]); } },
    },
    checkConnection: options.connection ?? (async () => ({})), onState: (state) => { states.push(state); }, now: () => now,
  });
  const second = async () => { now += 1_000; buddy.tick(); await settle(); };
  return {
    buddy, settings, scouted, stopped, states, second, opened, looked, noted,
    replayIs: (file: string | null) => { replay = file; },
    scoutIs: (state: ScoutStatus["state"]) => { scoutState = state; },
    /** A game as it arrives: the loading page first, its players a second later. */
    async play(...names: string[]) {
      now += 600_000; guid += 1;
      const add = (key: string) => entries.push({ key: base + key, createdAt: now, lastUsedAt: now });
      add(`/gamedata/webui/dist/MatchmakingGameLoadingPanel/MatchmakingGameLoadingPanel.html?guid=${guid}`);
      await second();
      for (const name of names) {
        const key = `/web-api/v2/aurora-profile-by-toon/${name}/30?request_flags=scr_mmgameloading`;
        const at = entries.findIndex((e) => e.key === base + key);
        if (at >= 0) entries.splice(at, 1);
        add(key);
      }
      await second(); await second();
    },
  };
}

test("without knowing you, both players are shown and nobody is scouted; This is me starts the scout on the other one", async () => {
  const t = setup();
  await t.play("Me", "Them");
  assert.deepEqual(t.buddy.state().game?.players.map((p) => [p.name, p.state, p.isMe]), [["Me", "ready", false], ["Them", "ready", false]]);
  assert.equal(t.scouted.length, 0);
  t.buddy.thisIsMe({ name: "Me", gateway: 30 });
  assert.deepEqual([t.scouted[0].name, t.scouted[0].me.name], ["Them", "Me"]);
  assert.deepEqual(t.settings.self, ["30|me"]);
  assert.deepEqual(t.buddy.state().game?.players.map((p) => p.isMe), [true, false]);
});

test("your other IDs on the same account are you as well", async () => {
  const t = setup({ self: ["30|me"] });
  await t.play("MyAlt", "Them");
  assert.deepEqual([t.scouted[0].name, t.scouted[0].me.name], ["Them", "MyAlt"]);
});

test("a wrong This is me can be taken back, and the right one replaces it", async () => {
  const t = setup();
  await t.play("Me", "Them");
  t.buddy.thisIsMe({ name: "Them", gateway: 30 });
  assert.equal(t.scouted.at(-1)?.name, "Me");
  t.buddy.notMe({ name: "Them", gateway: 30 });
  assert.deepEqual(t.settings.self, []);
  assert.equal(t.buddy.state().scout, null);
  t.buddy.thisIsMe({ name: "Them", gateway: 30 });
  t.buddy.thisIsMe({ name: "Me", gateway: 30 });
  assert.deepEqual(t.settings.self, ["30|me"]);
  assert.equal(t.scouted.at(-1)?.name, "Them");
});

test("the one ID in two games running is learned as yours, though the players come after the game does; a rematch teaches nothing", async () => {
  const t = setup();
  await t.play("Me", "Them");
  await t.play("Them", "Me");
  assert.deepEqual(t.settings.self, []);
  await t.play("Me", "Other");
  assert.deepEqual(t.settings.self, ["30|me"]);
  assert.equal(t.scouted.at(-1)?.name, "Other");
});

test("an opponent met twice running is not taken for you when you came back under another ID", async () => {
  const t = setup();
  await t.play("Me", "Them");
  await t.play("MyAlt", "Them");
  assert.deepEqual(t.settings.self, []);
  await t.play("Smurf", "Other");
  assert.deepEqual(t.settings.self, ["30|smurf"], "the one account in two games running, under another ID");
});

test("the ID the matchmaking screen was opened with is you from the first game", async () => {
  const t = setup({ loggedIn: "MyAlt" });
  await t.play("Them", "Me");
  assert.deepEqual([t.settings.self, t.scouted.at(-1)?.name], [["30|me"], "Them"]);
});

test("the first start asks who you are: the account StarCraft knows is offered, and the answer finds you in the game", async () => {
  const t = setup({ loggedIn: "Me" }), { buddy, settings } = t;
  assert.deepEqual([buddy.state().setup, buddy.state().you], [true, null]);
  assert.deepEqual(await buddy.setupInfo(), { account: { name: "Me", gateway: 30, ids: [{ name: "Me", gateway: 30 }, { name: "MyAlt", gateway: 30 }] }, nickname: null });
  buddy.finishSetup({ nickname: "Nick", account: [{ name: "Me", gateway: 30 }, { name: "MyAlt", gateway: 30 }], names: ["Elsewhere"] });
  assert.deepEqual([settings.self, settings.knownMe, settings.setupDone], [["30|me", "30|myalt"], "Nick", true]);
  assert.deepEqual([buddy.state().setup, buddy.state().you], [false, { id: "Nick", nickname: "Nick" }]);
  assert.equal((await buddy.setupInfo()).nickname, "Nick");
  await t.play("Them", "Elsewhere");
  assert.deepEqual(buddy.state().game?.players.map((p) => p.isMe), [false, true]);
});

test("the opponent is ready once their records are there, not while they load or fail, and not while you are unknown", async () => {
  const t = setup({ self: ["30|me"] }), ready = () => t.buddy.state().ready;
  await t.play("Me", "Them");
  assert.equal(ready(), null);
  t.scoutIs("error"); await t.second();
  assert.equal(ready(), null);
  t.scoutIs("replays"); await t.second();
  assert.equal(ready(), t.buddy.state().game?.id);
  t.scoutIs("done"); await t.second();
  assert.equal(ready(), t.buddy.state().game?.id);
  t.scoutIs("history"); await t.play("Me", "Other");
  assert.equal(ready(), null, "the next game starts anew");
  const unknown = setup(); unknown.scoutIs("done");
  await unknown.play("Me", "Them");
  assert.equal(unknown.buddy.state().ready, null);
});

test("put off, the question does not come back; whoever is known already is not asked", () => {
  const t = setup();
  t.buddy.skipSetup();
  assert.deepEqual([t.buddy.state().setup, t.buddy.state().you, t.settings.setupDone], [false, null, true]);
  assert.deepEqual([setup({ self: ["30|me"] }).buddy.state().setup, setup({ self: ["30|me"] }).buddy.state().you], [false, { id: null, nickname: null }]);
});

test("the opponent is scouted also when your own profile cannot be loaded", async (t) => {
  t.mock.method(console, "warn", () => {});
  const game = setup({ self: ["30|me"], broken: ["Me"] });
  await game.play("Me", "Them");
  assert.deepEqual(game.buddy.state().game?.players.map((p) => [p.state, p.isMe]), [["error", true], ["ready", false]]);
  assert.deepEqual([game.scouted.at(-1)?.name, game.scouted.at(-1)?.me], ["Them", { name: "Me", gateway: 30, profile: { season: 20, buckets: [], accounts: [] } }]);
  // A Known Player is recognized by the ID in the game alone.
  const other = setup({ self: ["30|me"], broken: ["Them"], people: [person("Rival", "Them")] });
  await other.play("Me", "Them");
  assert.equal(other.buddy.state().game?.players[1].known[0]?.nickname, "Rival");
});

test("your own profile coming after the card is finished is still given to the scout, once", async (t) => {
  t.mock.method(console, "warn", () => {});
  let answers = false;
  const broken = ["Me"], game = setup({ self: ["30|me"], broken, wait: () => new Promise((resolve) => { const look = () => (answers ? resolve() : setTimeout(look, 5)); look(); }) });
  await game.play("Me", "Them");
  game.scoutIs("done");
  await game.second();
  const asked = game.scouted.length;
  await game.second();
  assert.equal(game.scouted.length, asked);
  broken.length = 0; answers = true;
  await new Promise((resolve) => setTimeout(resolve, 40));
  await game.second();
  await game.second();
  assert.equal(game.scouted.length, asked + 1);
  assert.deepEqual(game.scouted.at(-1)?.me.profile.accounts.map((a) => a.toon), ["Me", "MyAlt"]);
});

test("someone found by a barcode alone is marked uncertain, without that player's other names, and is never you", async () => {
  const t = setup({ self: ["30|me"], uncertain: true, people: [person("Alice", "Them", "AliceMain")] });
  await t.play("Me", "Them");
  const them = t.buddy.state().game!.players[1];
  assert.deepEqual([them.known, them.alsoKnownAs], [[{ id: "Alice", nickname: "Alice", note: "", via: "Them", uncertain: true }], []]);
  const other = setup({ knownMe: "Alice", uncertain: true, people: [person("Alice", "Them")] });
  await other.play("Me", "Them");
  assert.deepEqual(other.buddy.state().game?.players.map((p) => p.isMe), [false, false]);
});

test("your Known Player is you on any of their IDs; a mark on a card counts more; Not me takes both back", async () => {
  const t = setup({ knownMe: "Nick", people: [person("Nick", "MyAlt")] });
  await t.play("Me", "Them");
  assert.deepEqual([t.scouted[0].name, t.settings.self], ["Them", []]);
  t.buddy.notMe({ name: "Me", gateway: 30 });
  assert.deepEqual([t.settings.knownMe, t.buddy.state().scout], [null, null]);
  t.buddy.setKnownMe("Nick");
  assert.deepEqual(t.buddy.state().game?.players.map((p) => p.isMe), [true, false]);
  t.settings.self = ["30|them"];
  assert.deepEqual(t.buddy.state().game?.players.map((p) => p.isMe), [false, true]);
});

test("when both players have a name of yours, you are asked, and the answer holds", async () => {
  const t = setup({ knownMe: "Nick", people: [person("Nick", "MyAlt", "Smurf")] });
  await t.play("Me", "Them");
  assert.deepEqual(t.buddy.state().game?.players.map((p) => p.isMe), [false, false]);
  t.buddy.thisIsMe({ name: "Me", gateway: 30 });
  assert.deepEqual([t.buddy.state().game?.players.map((p) => p.isMe), t.settings.knownMe], [[true, false], "Nick"]);
  assert.equal(t.scouted.at(-1)?.name, "Them");
});

test("a finished card is not asked for again; a new game stops the last scout; turning tracking off stops everything", async () => {
  const t = setup({ self: ["30|me"] });
  await t.play("Me", "Them");
  t.scoutIs("done");
  await t.second();
  const asked = t.scouted.length;
  await t.second();
  assert.equal(t.scouted.length, asked);
  const sent = t.states.length;
  await t.second();
  assert.equal(t.states.length, sent, "nothing changed: nothing is sent");
  await t.play("Me", "Other");
  assert.equal(t.stopped.at(-1), t.buddy.state().game?.id);
  assert.equal(t.scouted.at(-1)?.name, "Other");
  t.buddy.setTracking(false);
  assert.equal(t.stopped.at(-1), null);
  assert.deepEqual([t.buddy.state().tracking, t.buddy.state().game, t.buddy.state().scout], [false, null, null]);
});

test("the connection is told in plain words and checked again sooner while it is missing", async () => {
  let checks = 0, running = false;
  const t = setup({ connection: async () => { checks += 1; if (!running) throw new StarCraftApiError("process-not-running", "no StarCraft.exe"); } });
  await t.second();
  assert.deepEqual([t.buddy.state().connection.state, t.buddy.state().connection.title], ["disconnected", "StarCraft is not running"]);
  running = true;
  for (let i = 0; i < 5; i += 1) await t.second();
  assert.equal(t.buddy.state().connection.state, "connected");
  assert.equal(checks, 2);
  for (let i = 0; i < 20; i += 1) await t.second();
  assert.equal(checks, 2);
});

test("a Known Player comes with their note, the ID that tells, and the names that are not IDs of this account, once", async () => {
  const t = setup({ self: ["30|me"], people: [{ id: "s", nickname: "Stork", note: "Fast Carriers", names: ["Smurf", "Elsewhere", "elsewhere", "Stork"] }] });
  await t.play("Me", "Them");
  const them = t.buddy.state().game!.players[1];
  assert.deepEqual(them.known, [{ id: "s", nickname: "Stork", note: "Fast Carriers", via: "Smurf" }]);
  assert.deepEqual(them.alsoKnownAs, ["elsewhere"]);
});

test("asked for while StarCraft runs, the repair says to close it, and says so long enough to be read", async () => {
  const t = setup({ starCraftRuns: true });
  await t.second();
  await t.buddy.repairCache();
  const note = () => t.buddy.state().repairNote;
  for (let i = 0; i < 15; i += 1) await t.second();
  assert.match(note() ?? "", /^Close StarCraft: Remastered first/);
  for (let i = 0; i < 6; i += 1) await t.second();
  assert.equal(note(), null);
});

test("the opponent is noted for the Repalyzer, and the game opens in it once StarCraft saved the replay", async () => {
  const t = setup({ self: ["30|me"] });
  await t.play("Me", "Them");
  const startedAt = t.buddy.state().game!.startedAt;
  assert.deepEqual(t.noted.at(-1), [startedAt, "Them"]);
  assert.ok(t.noted.every(([, name]) => name === "Them"), "never you");
  await assert.rejects(t.buddy.openReplay(), /no longer there/);
  for (let i = 0; i < 10; i += 1) await t.second();
  assert.equal(t.buddy.state().replaySaved, false);
  const looks = t.looked.length;
  t.replayIs("C:\\game.rep");
  for (let i = 0; i < 6; i += 1) await t.second();
  assert.equal(t.buddy.state().replaySaved, true);
  assert.ok(t.looked.length - looks <= 2, "every few seconds, and not after it was found");
  await t.buddy.openReplay();
  assert.deepEqual(t.opened, ["C:\\game.rep"]);
  t.replayIs(null);
  await t.play("Me", "Other");
  assert.equal(t.buddy.state().replaySaved, false, "the next game has its own");
});

test("without the option nothing is noted or offered; the replay still tells that the game is over", async () => {
  const t = setup({ self: ["30|me"] });
  t.settings.repalyzer = false;
  await t.play("Me", "Them");
  t.replayIs("C:\\game.rep");
  for (let i = 0; i < 12; i += 1) await t.second();
  const { over, replaySaved, options } = t.buddy.state();
  assert.deepEqual([t.noted, over, replaySaved, options.repalyzer], [[], true, false, false]);
});

test("a game is over once its replay is saved, StarCraft is closed, or no game takes that long; the next one is not", async () => {
  let running = true;
  const t = setup({ self: ["30|me"], connection: async () => { if (!running) throw new StarCraftApiError("process-not-running", "no StarCraft.exe"); } });
  const over = () => t.buddy.state().over;
  assert.equal(over(), false, "no game");
  await t.play("Me", "Them");
  for (let i = 0; i < 20; i += 1) await t.second();
  assert.equal(over(), false);
  t.replayIs("C:\\game.rep");
  for (let i = 0; i < 6; i += 1) await t.second();
  assert.equal(over(), true);
  t.replayIs(null);
  await t.play("Me", "Other");
  assert.equal(over(), false);
  running = false;
  for (let i = 0; i < 31; i += 1) await t.second();
  assert.equal(over(), true, "closed");
  running = true;
  for (let i = 0; i < 6; i += 1) await t.second();
  assert.equal(over(), true, "and it does not come back when StarCraft does");
  await t.play("Me", "Them");
  assert.equal(over(), false);
  for (let i = 0; i < 4 * 3_600 + 1; i += 1) await t.second();
  assert.equal(over(), true, "hours later");
});

test("Not me pressed by mistake: This is me brings your Known Player back, but not for the other player", async () => {
  const t = setup({ self: ["30|me"], knownMe: "Nick", people: [person("Nick", "MyAlt")] });
  await t.play("Me", "Them");
  t.buddy.notMe({ name: "Me", gateway: 30 });
  assert.equal(t.settings.knownMe, null);
  t.buddy.thisIsMe({ name: "Me", gateway: 30 });
  assert.deepEqual([t.settings.knownMe, t.buddy.state().you], ["Nick", { id: "Nick", nickname: "Nick" }]);
  t.buddy.notMe({ name: "Me", gateway: 30 });
  t.buddy.thisIsMe({ name: "Them", gateway: 30 });
  assert.equal(t.settings.knownMe, null);
});
