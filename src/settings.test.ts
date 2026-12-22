import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SettingsFile } from "./settings.js";

test("tracking is on at the first start, and changes are there at the next one", (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "buddy-settings-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = path.join(folder, "new", "settings.json");
  const first = new SettingsFile(file);
  assert.deepEqual([first.value.tracking, first.value.self, first.value.setupDone, first.value.sound, first.value.openWithStarCraft, first.value.repalyzer, first.value.syncPlayers], [true, [], false, true, false, true, false]);
  assert.equal(first.value.textSize, 100);
  first.save({ textSize: 130, tracking: false, self: ["30|me"], knownMe: "seed-1", setupDone: true, sound: false, openWithStarCraft: true });
  const kept = path.join(folder, "new", "settings.corrupt.json");
  const second = new SettingsFile(file);
  assert.deepEqual([second.value.tracking, second.value.self, second.value.knownMe], [false, ["30|me"], "seed-1"]);
  assert.deepEqual([second.value.setupDone, second.value.sound, second.value.openWithStarCraft], [true, false, true]);
  assert.ok(!existsSync(kept));
  assert.equal(second.value.textSize, 130);
  t.mock.method(console, "warn", () => {});
  for (const damaged of ["{ half", "null", JSON.stringify({ textSize: 900, self: "x", knownMe: 3, previousPlayers: [1, "a"] })]) {
    writeFileSync(file, damaged);
    const { value } = new SettingsFile(file);
    assert.deepEqual([value.tracking, value.textSize], [true, 100]);
    assert.deepEqual([value.self, value.knownMe], [[], null]);
  }
  assert.equal(readFileSync(kept, "utf8"), "{ half", "a damaged file is kept beside the new one");
});
