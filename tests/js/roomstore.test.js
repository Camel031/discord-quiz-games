import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRoom, saveRoom } from '../../worker/roomstore.js';

/** The synchronous ctx.storage.kv interface over a Map; values are copied like storage does. */
function fakeKv() {
  const map = new Map();
  return {
    map,
    get: (key) => structuredClone(map.get(key)),
    put: (key, value) => {
      map.set(key, structuredClone(value));
    },
    delete: (key) => map.delete(key),
  };
}

const meta = {
  code: 'abcde12345',
  guildId: 'g1',
  channelId: 'c1',
  hostUserId: 'u1',
  hostHash: 'ff'.repeat(32),
  createdAt: 1000,
  lastActivityAt: 2000,
  endedAt: null,
  endReason: null,
};

const record = {
  meta,
  room: { version: 1, current: 'universities', seq: 3, games: { universities: { found: [['0001', { by: 'a', at: 1500 }]] } } },
  tally: { universities: { u2: { name: 'alice', points: 1, correct: 1, attempts: 1, repeats: 0 } } },
  recent: ['m1', 'm2'],
  announced: ['festivals'],
  reactions: { tokens: 3, at: 1000, items: [], pausedUntil: 0 },
  scores: {
    nextSeq: 2,
    pending: { festivals: { u3: { name: 'carol', points: 0, correct: 0, attempts: 1, repeats: 1 } } },
    inflight: { seq: 1, games: { universities: { u2: { name: 'alice', points: 1, correct: 1, attempts: 1, repeats: 0 } } } },
    dueAt: 12_000,
    retryAt: 61_000,
  },
};

test('an empty store has no room', () => {
  assert.equal(loadRoom(fakeKv()), null);
});

test('a saved record loads back the same', () => {
  const kv = fakeKv();
  saveRoom(kv, record);
  assert.deepEqual(loadRoom(kv), record);
});

test('an ended room keeps only its meta and summary', () => {
  const kv = fakeKv();
  const ended = { meta: { ...meta, endedAt: 3000, endReason: 'idle' }, summary: { games: [] } };
  saveRoom(kv, ended);
  assert.deepEqual(loadRoom(kv), ended);
});

test('saving part of a record keeps the rest', () => {
  const kv = fakeKv();
  saveRoom(kv, record);
  saveRoom(kv, { recent: ['m3'] });
  assert.deepEqual(loadRoom(kv), { ...record, recent: ['m3'] });
});

test('the record keys come in order', () => {
  const kv = fakeKv();
  saveRoom(kv, { summary: { games: [] }, global: { players: ['u2'], credited: {} }, ...record });
  assert.deepEqual(Object.keys(loadRoom(kv)), [
    'meta', 'room', 'tally', 'recent', 'announced', 'reactions', 'scores', 'global', 'summary',
  ]);
});

test('an unknown key is an error', () => {
  assert.throws(() => saveRoom(fakeKv(), { metta: meta }), /unknown room record key: metta/);
});
