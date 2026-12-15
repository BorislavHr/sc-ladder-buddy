import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { rotateLog } from './logging.js';

test('a full log moves to desktop.old.log, replacing the older one; a smaller log stays', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'buddy-log-'));
  try {
    const log = path.join(root, 'desktop.log'), old = path.join(root, 'desktop.old.log');
    assert.equal(rotateLog(log, 10), 0, 'no log yet');
    writeFileSync(log, 'short');
    assert.equal(rotateLog(log, 10), 5);
    assert.ok(existsSync(log) && !existsSync(old));
    writeFileSync(old, 'oldest');
    writeFileSync(log, 'long enough to rotate');
    assert.equal(rotateLog(log, 10), 0);
    assert.ok(!existsSync(log));
    assert.equal(readFileSync(old, 'utf8'), 'long enough to rotate');
  } finally { await rm(root, { recursive: true, force: true }); }
});
