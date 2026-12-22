import assert from "node:assert/strict";
import test from "node:test";
import { extractRankedHistoryMatches, extractReplayUploads, isBlockedReplayHost, isGatewayStatusResponse, isRecognizableProfileResponse, logReason, parseNetstatListeningPorts, parseTasklistStarCraftProcessIds, plainReason, StarCraftApiError } from "./api.js";

test("parseTasklistStarCraftProcessIds finds only exact StarCraft.exe rows", () => {
  const output = [
    '"StarCraft.exe","4120","Console","1","512,340 K"',
    '"Other.exe","9876","Console","1","10,000 K"',
    '"STARCRAFT.EXE";"7300";"Console";"1";"600,000 K"',
    'INFO: No tasks are running which match the specified criteria.',
  ].join("\r\n");

  assert.deepEqual(parseTasklistStarCraftProcessIds(output), [4120, 7300]);
});

test("parseTasklistStarCraftProcessIds tolerates localized no-result output", () => {
  assert.deepEqual(
    parseTasklistStarCraftProcessIds(
      "ИНФОРМАЦИЯ: Няма изпълнявани задачи, които отговарят на зададените критерии."
    ),
    []
  );
});

test("parseNetstatListeningPorts handles IPv4, IPv6, and localized state labels", () => {
  const output = [
    "Active Connections",
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    0.0.0.0:6112           0.0.0.0:0              LISTENING       4120",
    "  TCP    [::1]:53001            [::]:0                 ABHÖREN         4120",
    "  TCP    127.0.0.1:53002        127.0.0.1:443          ESTABLISHED     4120",
    "  TCP    127.0.0.1:3030         0.0.0.0:0              LISTENING       9999",
    "  UDP    0.0.0.0:6113           *:*                                    4120",
    "  TCP    0.0.0.0:6112           0.0.0.0:0              LISTENING       4120",
  ].join("\r\n");

  assert.deepEqual(parseNetstatListeningPorts(output, [4120]), [6112, 53001]);
});

test("parseNetstatListeningPorts supports multiple StarCraft processes", () => {
  const output = [
    "TCP  127.0.0.1:51000  0.0.0.0:0  LISTENING  4120",
    "TCP  127.0.0.1:52000  0.0.0.0:0  LISTENING  7300",
  ].join("\n");

  assert.deepEqual(parseNetstatListeningPorts(output, [7300, 4120]), [51000, 52000]);
});


test("only the StarCraft API's own answers are taken for it", () => {
  assert.equal(isGatewayStatusResponse({ 20: { name: "Europe", region: "eu" } }), true);
  for (const other of [null, [], {}, { 20: { name: "" } }, { status: "ok" }]) assert.equal(isGatewayStatusResponse(other), false);
  assert.equal(isRecognizableProfileResponse({ scr_profile: { toons: [] } }), true);
  for (const other of [null, {}, { error: "x", toons: [] }, { scr_profile: 1, toons: [] }]) assert.equal(isRecognizableProfileResponse(other), false);
});

test("history rows give the map and players; uploads give when and where, from either place", () => {
  const player = { name: "A", game_result: { A: { attributes: { race: "zerg" }, result: "Win" } }, game_info: { attributes: { map_name: "Radeon" } } };
  const raw = { players: [{ 1: player }] };
  assert.deepEqual(extractRankedHistoryMatches([{ "MM-1": raw }, null]), [{ matchId: "MM-1", mapTitle: "Radeon", players: [{ name: "A", race: "zerg", result: "Win" }], raw }]);
  assert.deepEqual(extractRankedHistoryMatches({}), []);
  assert.deepEqual(extractReplayUploads({ replays: [{ url: "https://x/1", md5: "m", create_time: "1765000000" }, { attributes: { url: "https://x/2" }, create_time: "18446744073709551615" }] }),
    [{ createTime: 1765000000, url: "https://x/1", md5: "m" }, { createTime: undefined, url: "https://x/2", md5: undefined }]);
  assert.deepEqual(extractReplayUploads(null), []);
});

test("replays are never fetched from this PC or the local network", () => {
  for (const host of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.1", "172.20.0.1", "169.254.1.1", "[::1]", "[::ffff:7f00:1]", "[fe80::1]"]) assert.equal(isBlockedReplayHost(host), true, host);
  for (const host of ["storage.googleapis.com", "8.8.8.8", "fcdn.example"]) assert.equal(isBlockedReplayHost(host), false, host);
});

test("the card says in plain words why StarCraft gave no answer, and the log never has the answer itself", () => {
  const failed = new StarCraftApiError("api-request-failed", 'SC:R API request failed on verified port 5000: HTTP 500 Error: {"name":"Someone"}', 5000);
  assert.equal(plainReason(failed), "StarCraft could not look it up");
  assert.equal(plainReason(new StarCraftApiError("api-request-failed", "late", 5000, true)), "StarCraft took too long to answer");
  assert.equal(plainReason(new StarCraftApiError("process-not-running", "x")), "StarCraft is not running");
  assert.equal(plainReason(new TypeError("x is undefined")), "something unexpected went wrong");
  assert.deepEqual([logReason(failed), logReason(new Error("Broken: Someone"))], ["HTTP 500", "Broken"]);
});
