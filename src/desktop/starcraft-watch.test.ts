import assert from "node:assert/strict";
import test from "node:test";
import { StarCraftWatch } from "./starcraft-watch.js";

test("each start of StarCraft is told once, one missed look is not an end, and nothing is told after stop", async () => {
  let running = false, started = 0, looks = 0;
  const watch = new StarCraftWatch(async () => { looks += 1; return running; }, () => { started += 1; }, 1);
  const look = async (times = 1) => { for (const until = looks + times; looks < until;) await new Promise((resolve) => setTimeout(resolve, 1)); await new Promise((resolve) => setImmediate(resolve)); };
  watch.start(); watch.start();
  await look(2);
  assert.equal(started, 0);
  running = true; await look(4);
  assert.equal(started, 1);
  running = false; await look(5);
  running = true; await look(3);
  assert.equal(started, 2);
  watch.stop();
  const before = looks;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(looks <= before + 1);

  const answers = [true, false, true, false, false, true];
  let opened = 0;
  const once = new StarCraftWatch(async () => answers.shift() ?? true, () => { opened += 1; }, 1);
  once.start();
  while (answers.length) await new Promise((resolve) => setTimeout(resolve, 1));
  await new Promise((resolve) => setTimeout(resolve, 5));
  once.stop();
  assert.equal(opened, 2);
});
