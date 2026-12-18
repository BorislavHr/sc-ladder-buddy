import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KnownPlayersStore, validateState } from './store.js';

const seeds = path.resolve('data');
const made: string[] = [];
const temporary = () => { const folder = mkdtempSync(path.join(os.tmpdir(), 'buddy-known-')); made.push(folder); return folder; };
after(() => { for (const folder of made) rmSync(folder, { recursive: true }); });
const fixture = () => new KnownPlayersStore(path.join(temporary(), 'known-players.json'), seeds);
test('provided lists contain only names and include the personal updates', () => {
  const store = fixture();
  const state = store.initialize('both');
  assert.equal(state.players.length, 360);
  assert.equal(state.players.some(player => player.nickname === 'Queen'), true);
  assert.equal(JSON.stringify(state).includes('auroraId'), false);
  assert.equal(JSON.stringify(state).includes('battleTag'), false);
  assert.equal(state.players.every(player => player.names.every(name => !/^[Il1]+$/.test(name))), true);
});
test('invalid import does not replace the saved list and removing provided entries keeps edited ones', () => {
  const store = fixture();
  let state = store.initialize('korean');
  const selected = state.players[0];
  state = store.upsert({ ...selected, note: 'My edit' });
  state = store.removeProvided('korean');
  assert.equal(state.players.length, 1);
  assert.equal(state.players[0].id, selected.id);
  const before = JSON.stringify(state);
  assert.throws(() => store.import({ ...state, players: [{ ...selected, names: ['   '] }] }), /invalid name/);
  assert.equal(JSON.stringify(store.read()), before);
});
test('group removal leaves players ungrouped and import rejects malformed entries', () => {
  const store = fixture();
  store.initialize('empty');
  const group = store.addGroup('Friends').groups[0];
  const player = store.upsert({ nickname: 'Friend', group: group.id, names: ['Alias'], note: '' }).players[0];
  assert.equal(store.removeGroup(group.id).players.find(item => item.id === player.id)?.group, null);
  assert.throws(() => validateState({ schemaVersion: 1, initialized: true, groups: [], players: [{ ...player, group: null, names: [4] }] }), /invalid name/);
});
test('provided updates merge by id, keep edited players and can be declined', () => {
  const store = fixture();
  store.initialize('both');
  const before = store.read().players.length;
  const info = store.updatesAvailable();
  assert.ok(info && info.count > 0);
  const state = store.applyUpdates();
  assert.equal(state.updates, 'applied');
  assert.ok(state.players.length >= before - 2);
  assert.equal(JSON.stringify(state).includes('auroraId'), false);
  assert.equal(state.players.every(player => player.names.every(name => !/^[Il1]+$/.test(name))), true);
  assert.equal(fixture().declineUpdates().updates, 'declined');
});

test('a damaged list is set aside, the copy kept before the last change takes its place, and a missing list starts empty', () => {
  const directory = temporary();
  const file = path.join(directory, 'known-players.json');
  const store = new KnownPlayersStore(file, seeds);
  store.upsert({ nickname: 'First', names: ['first1'] });
  store.upsert({ nickname: 'Second', names: ['second1'] });
  writeFileSync(file, '{ damaged');
  assert.deepEqual(store.read().players.map(player => player.nickname), ['First'], 'the copy from before the last change');
  const aside = readdirSync(directory).filter(name => name.startsWith('known-players.corrupt-'));
  assert.equal(aside.length, 1, 'the damaged file is kept for inspection');
  assert.equal(readFileSync(path.join(directory, aside[0]), 'utf8'), '{ damaged');
  assert.deepEqual(store.read().players.map(player => player.nickname), ['First'], 'the restored copy is now the saved list');
  const saved = store.upsert({ nickname: 'Third', names: ['third1'] });
  assert.deepEqual(saved.players.map(player => player.nickname), ['First', 'Third']);
  writeFileSync(file, '{ damaged');
  writeFileSync(file + '.backup', '{ also damaged');
  assert.throws(() => store.read(), 'nothing readable is left: the error reaches the user');
  rmSync(file);
  assert.deepEqual(store.read().players, [], 'deleting the list resets it; the backup does not bring it back');
  writeFileSync(file + '.backup', '{ the old list');
  store.upsert({ nickname: 'New', names: ['new1'] });
  store.upsert({ nickname: 'Newer', names: ['newer1'] });
  const kept = readdirSync(directory).filter(name => name.startsWith('known-players.deleted-'));
  assert.deepEqual(kept.map(name => readFileSync(path.join(directory, name), 'utf8')), ['{ the old list'], 'but it is kept, not written over');
});

test('a newer provided update is offered again after one was applied or declined, and adds players only to the lists in use', () => {
  const directory = temporary();
  for (const name of ['known-korean.json', 'known-foreigner.json']) writeFileSync(path.join(directory, name), readFileSync(path.join(seeds, name)));
  const update = (names: string[]) => writeFileSync(path.join(directory, 'aka-updates.json'), JSON.stringify({ upserts: [
    { id: 'new-korean', name: 'NewKorean', category: 'korean', aliases: names.map(toon => ({ toon })) },
    { id: 'new-foreigner', name: 'NewForeigner', category: 'foreigner', aliases: [{ toon: 'NewForeigner' }] }] }));
  update(['NewKorean']);
  const store = new KnownPlayersStore(path.join(directory, 'known-players.json'), directory);
  store.initialize('korean');
  assert.equal(store.updatesAvailable()?.pending, true);
  assert.equal(store.updatesAvailable()?.count, 1, 'only the Korean list is in use');
  const applied = store.applyUpdates();
  assert.equal(applied.players.some(p => p.id === 'new-foreigner'), false);
  assert.equal(applied.players.some(p => p.id === 'new-korean'), true);
  assert.equal(store.updatesAvailable()?.pending, false);
  // The app brings a newer file: offered again, and declining it is remembered for that file only.
  update(['NewKorean', 'NewKorean2']);
  assert.equal(store.updatesAvailable()?.pending, true);
  store.declineUpdates();
  assert.equal(store.updatesAvailable()?.pending, false);
  update(['NewKorean', 'NewKorean3']);
  assert.equal(store.updatesAvailable()?.pending, true);
  // A list saved before versions were kept (1.0.x) is offered the update once.
  const legacy = { ...store.read(), updates: 'applied' as const };
  delete (legacy as { updatesVersion?: string }).updatesVersion;
  store.import(legacy);
  assert.equal(store.updatesAvailable()?.pending, true);
});

test('names given to a player leave anyone else, are not repeated, and cannot be barcodes', () => {
  const store = fixture();
  store.initialize('empty');
  store.upsert({ nickname: 'One', names: ['Shared', 'Own'] });
  const two = store.upsert({ nickname: 'Two', names: ['Second'] }).players[1];
  const state = store.assign(['SHARED', 'second', 'New'], two.id);
  assert.deepEqual(state.players.map(player => player.names), [['Own'], ['Second', 'SHARED', 'New']]);
  assert.throws(() => store.assign(['Fine', 'IlIl'], two.id), /usable name/);
  assert.throws(() => store.assign([], two.id), /usable name/);
  assert.throws(() => store.assign(Array.from({ length: 200 }, (_, i) => `Many${i}`), two.id), /at most 200 IDs; Two would have 203/);
  assert.deepEqual(store.read().players[1].names, ['Second', 'SHARED', 'New']);
});

test('the provided lists hold nicknames and IDs only: no Battle.net accounts, account numbers or notes', () => {
  const allowed = new Set(['schemaVersion', 'group', 'players', 'id', 'nickname', 'note', 'names', 'createdAt', 'updatedAt', 'upserts', 'deletedIds', 'name', 'category', 'aliases', 'toon']);
  for (const file of ['known-korean.json', 'known-foreigner.json', 'aka-updates.json']) {
    JSON.parse(readFileSync(path.join(seeds, file), 'utf8'), function (this: unknown, key, value: unknown) {
      if (!Array.isArray(this) && key) assert.ok(allowed.has(key), `${file}: ${key}`);
      if (key === 'note') assert.equal(value, '');
      if (typeof value === 'string') assert.doesNotMatch(value, /#\d{4,}$/, `${file}: a BattleTag`);
      return value;
    });
  }
});

test('a list from the Repalyzer with a barcode name and its own setting loads, and an edit here keeps both', () => {
  const store = fixture();
  store.initialize('empty');
  const id = store.upsert({ nickname: 'Rival', names: ['RivalOne'], findNames: true }).players[0].id;
  const file = (store as unknown as { file: string }).file;
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.players[0].names.push('IlIlIl');
  writeFileSync(file, JSON.stringify(saved));
  assert.deepEqual(store.read().players[0].names, ['RivalOne', 'IlIlIl']);
  const state = store.upsert({ id, nickname: 'Rival', note: 'edited here', names: ['RivalOne', 'IlIlIl'] });
  assert.equal(state.players[0].findNames, true);
  assert.equal(state.players[0].note, 'edited here');
});
