import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { transferReplay } from "./replay-transfer.js";

const address = "https://replays.example/game.rep";
const bytes = Buffer.from("complete replay test payload");
const md5 = createHash("md5").update(bytes).digest("hex");
const validate = (url: string) => new URL(url);

test("temporary HTTP failure retries and returns verified bytes", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1
    ? new Response(null, { status: 503 }) : new Response(bytes));
  const response = await transferReplay(address, md5, validate);
  assert.equal(response.headers.get('x-scr-replay-sha256'), createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(calls, 2);
});

test("checksum mismatch retries without delivering corrupt bytes", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response("corrupt"); });
  await assert.rejects(transferReplay(address, md5, validate), /checksum/);
  assert.equal(calls, 2);
});

test("body failure retries the entire transfer", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++calls > 1) return new Response(bytes);
    return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("terminated")); } }));
  });
  assert.deepEqual(Buffer.from(await (await transferReplay(address, md5, validate)).arrayBuffer()), bytes);
  assert.equal(calls, 2);
});

test("404 retries are bounded and explain server unavailability", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response(null, { status: 404 }); });
  await assert.rejects(transferReplay(address, undefined, validate), /currently unavailable.*404/);
  assert.equal(calls, 2);
});

test("unsafe redirect is rejected before fetching its destination", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } }); });
  await assert.rejects(transferReplay(address, undefined, (url) => {
    if (url.includes("127.0.0.1")) throw new Error("unsafe destination");
    return new URL(url);
  }), /unsafe/);
  assert.equal(calls, 1);
});

test("oversized responses are not retried", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response(null, { headers: { "content-length": String(33 * 1024 * 1024) } }); });
  await assert.rejects(transferReplay(address, undefined, validate), /limit/);
  assert.equal(calls, 1);
});

test("permanent HTTP errors are not retried", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return new Response(null, { status: 403 }); });
  await assert.rejects(transferReplay(address, undefined, validate), /403/);
  assert.equal(calls, 1);
});

test("short bodies are rejected even without a server checksum", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(bytes, { headers: { "content-length": String(bytes.length + 1) } }));
  await assert.rejects(transferReplay(address, undefined, validate), /incomplete/);
});

test("decoded body gets fresh length and no compression header", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(bytes, { headers: { "content-encoding": "gzip", "content-length": "7" } }));
  const response = await transferReplay(address, md5, validate);
  assert.equal(response.headers.get("content-encoding"), null);
  assert.equal(response.headers.get("content-length"), String(bytes.length));
});
