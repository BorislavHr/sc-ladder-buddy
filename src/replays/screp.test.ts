import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readScrepJson } from "./screp.js";

test("the bundled SCREP runs, and what is not a replay is refused", async () => {
  await assert.rejects(readScrepJson(new TextEncoder().encode("not a replay")), /could not read the replay/);
  await assert.rejects(readScrepJson(new Uint8Array(1024 * 1024)), /could not read the replay/);
});

test("only a replay's header is asked for, so nobody's build can be read", () => {
  const source = readFileSync(new URL("./screp.ts", import.meta.url), "utf8");
  assert.match(source, /-computed=false/);
  assert.doesNotMatch(source, /-cmds/);
});
