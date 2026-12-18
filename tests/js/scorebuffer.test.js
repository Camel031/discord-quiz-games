import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  batchApplied,
  batchFailed,
  dropScores,
  newScoreBuffer,
  nextFlushAt,
  recordPending,
  takeBatch,
} from '../../worker/scorebuffer.js';

const correct = { gained: 1, status: 'correct' };
const wrong = { gained: 0, status: 'wrong' };
const stats = (name, points, right, attempts, repeats = 0) => ({ name, points, correct: right, attempts, repeats });

test('a new buffer has nothing to write', () => {
  const buffer = newScoreBuffer();
  assert.deepEqual(buffer, { nextSeq: 1, pending: {}, inflight: null, dueAt: null, retryAt: null });
  assert.equal(takeBatch(buffer), null);
  assert.equal(nextFlushAt(buffer), null);
});

test('recordPending sets dueAt once', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  recordPending(buffer, 'universities', 'u1', 'alice', wrong, 5000);
  assert.equal(buffer.dueAt, 10_000);
  assert.deepEqual(buffer.pending, { universities: { u1: stats('alice', 1, 1, 2) } });
});

test('takeBatch moves pending to inflight', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  const batch = takeBatch(buffer);
  assert.deepEqual(batch, { seq: 1, games: { universities: { u1: stats('alice', 1, 1, 1) } } });
  assert.equal(buffer.inflight, batch);
  assert.equal(buffer.nextSeq, 2);
  assert.deepEqual(buffer.pending, {});
  assert.equal(buffer.dueAt, null);
  // The buffer is stored with the room as it is.
  assert.deepEqual(JSON.parse(JSON.stringify(buffer)), buffer);
});

test('takeBatch returns the same inflight until it is applied', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  const first = structuredClone(takeBatch(buffer));
  recordPending(buffer, 'universities', 'u2', 'bob', correct, 1000);
  assert.deepEqual(takeBatch(buffer), first);
  assert.equal(buffer.nextSeq, 2);

  batchApplied(buffer);
  assert.equal(buffer.inflight, null);
  assert.deepEqual(takeBatch(buffer), { seq: 2, games: { universities: { u2: stats('bob', 1, 1, 1) } } });
  batchApplied(buffer);
  assert.equal(takeBatch(buffer), null);
});

test('takeBatch keeps extra fields with the inflight batch', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  const extra = { globalRows: [{ userId: 'u1', game: 'universities', points: 1, correct: 1 }], day: '2026-12-10' };
  const batch = takeBatch(buffer, extra);
  assert.deepEqual(batch, { seq: 1, games: { universities: { u1: stats('alice', 1, 1, 1) } }, ...extra });
  assert.equal(buffer.inflight, batch);
  assert.deepEqual(JSON.parse(JSON.stringify(buffer)), buffer);

  // A retry sends the batch as it was taken; the extra fields of a later call are ignored.
  const taken = structuredClone(batch);
  recordPending(buffer, 'universities', 'u2', 'bob', correct, 1000);
  assert.deepEqual(takeBatch(buffer, { globalRows: [], day: '2026-12-11' }), taken);
  batchApplied(buffer);
  assert.deepEqual(takeBatch(buffer, { globalRows: [], day: '2026-12-11' }), {
    seq: 2, games: { universities: { u2: stats('bob', 1, 1, 1) } }, globalRows: [], day: '2026-12-11',
  });
});

test('takeBatch with nothing to write clears a retry time', () => {
  // A batch whose leaderboard reads failed is tried again later; if its scores are dropped
  // meanwhile, nothing is left to retry and nothing stays due.
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  batchFailed(buffer, 1000);
  dropScores(buffer, { userId: 'u1' });
  assert.equal(takeBatch(buffer), null);
  assert.equal(nextFlushAt(buffer), null);
  assert.deepEqual(buffer, newScoreBuffer());
});

test('takeBatch with only empty games returns null and nothing stays due', () => {
  const buffer = { ...newScoreBuffer(), pending: { universities: {} }, dueAt: 5000 };
  assert.equal(takeBatch(buffer), null);
  assert.deepEqual(buffer, newScoreBuffer());
});

test('takeBatch takes leaderboard rows without any game', () => {
  // Leaderboard points not sent yet while nothing is pending (Ruling P-B13).
  const buffer = newScoreBuffer();
  const extra = { globalRows: [{ userId: 'u1', game: 'universities', points: 1, correct: 1 }], day: '2026-12-10' };
  assert.deepEqual(takeBatch(buffer, extra), { seq: 1, games: {}, ...extra });
  assert.equal(buffer.nextSeq, 2);
  batchApplied(buffer);
  // No rows and no games: nothing to write.
  assert.equal(takeBatch(buffer, { globalRows: [], day: '2026-12-10' }), null);
  assert.deepEqual(buffer, { ...newScoreBuffer(), nextSeq: 2 });
});

test('dropScores keeps a batch while it has leaderboard rows left', () => {
  // When a room qualifies, its batch carries rows of players with nothing in its games.
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u3', 'carol', correct, 0);
  const row = (userId) => ({ userId, game: 'universities', points: 1, correct: 1 });
  takeBatch(buffer, { globalRows: [row('u1'), row('u3')], day: '2026-12-10' });
  batchFailed(buffer, 10_000);
  dropScores(buffer, { userId: 'u3' });
  assert.deepEqual(buffer.inflight, { seq: 1, games: { universities: {} }, globalRows: [row('u1')], day: '2026-12-10' });
  assert.equal(nextFlushAt(buffer), 70_000);
  dropScores(buffer, { userId: 'u1' });
  assert.equal(buffer.inflight, null);
  assert.equal(nextFlushAt(buffer), null);
});

test('batchFailed sets retryAt', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  const batch = structuredClone(takeBatch(buffer));
  batchFailed(buffer, 20_000);
  assert.equal(buffer.retryAt, 80_000);
  assert.deepEqual(buffer.inflight, batch);
  batchApplied(buffer);
  assert.equal(buffer.retryAt, null);
});

test('dropScores removes a game or a user from pending and inflight', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  recordPending(buffer, 'festivals', 'u1', 'alice', correct, 0);
  recordPending(buffer, 'festivals', 'u2', 'bob', correct, 0);
  takeBatch(buffer);
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 1000);
  recordPending(buffer, 'universities', 'u2', 'bob', correct, 1000);
  recordPending(buffer, 'festivals', 'u2', 'bob', correct, 1000);

  dropScores(buffer, { game: 'festivals' });
  assert.deepEqual(buffer.inflight, { seq: 1, games: { universities: { u1: stats('alice', 1, 1, 1) } } });
  assert.deepEqual(buffer.pending, {
    universities: { u1: stats('alice', 1, 1, 1), u2: stats('bob', 1, 1, 1) },
  });

  // The inflight batch held only u1, so it is gone; its seq is not used again.
  dropScores(buffer, { userId: 'u1' });
  assert.equal(buffer.inflight, null);
  assert.deepEqual(buffer.pending, { universities: { u2: stats('bob', 1, 1, 1) } });
  assert.equal(buffer.dueAt, 11_000);
  assert.equal(takeBatch(buffer).seq, 2);
});

test('dropScores removes only the forgotten player from the leaderboard rows of the inflight batch', () => {
  // Ruling P-B20: /reset (a game) and a server removal (every game) leave the leaderboard alone;
  // only forgetting a player (/profile delete) takes rows out.
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  recordPending(buffer, 'universities', 'u2', 'bob', correct, 0);
  recordPending(buffer, 'festivals', 'u2', 'bob', correct, 0);
  const row = (userId, game) => ({ userId, game, points: 1, correct: 1 });
  takeBatch(buffer, {
    globalRows: [row('u1', 'universities'), row('u2', 'universities'), row('u3', 'universities'), row('u2', 'festivals')],
    day: '2026-12-10',
  });

  dropScores(buffer, { userId: 'u2' });
  assert.deepEqual(buffer.inflight.globalRows, [row('u1', 'universities'), row('u3', 'universities')]);
  dropScores(buffer, { game: 'universities' });
  assert.deepEqual(buffer.inflight.globalRows, [row('u1', 'universities'), row('u3', 'universities')]);
  dropScores(buffer, { game: 'universities', userId: 'u3' });
  assert.deepEqual(buffer.inflight.globalRows, [row('u1', 'universities')]);
  assert.equal(buffer.inflight.day, '2026-12-10');
});

test('a batch left with only leaderboard rows after a reset or a server removal is still written', () => {
  for (const game of ['universities', null]) {
    const buffer = newScoreBuffer();
    recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
    const rows = [{ userId: 'u1', game: 'universities', points: 1, correct: 1 }];
    takeBatch(buffer, { globalRows: rows, day: '2026-12-10' });
    batchFailed(buffer, 10_000);
    dropScores(buffer, { game });
    assert.deepEqual(buffer.inflight.globalRows, rows, String(game));
    assert.deepEqual(buffer.inflight.games, {}, String(game));
    assert.equal(nextFlushAt(buffer), 70_000, String(game));
    assert.equal(takeBatch(buffer).seq, 1, String(game));
  }
});

test('dropScores that empties the buffer leaves nothing due', () => {
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  takeBatch(buffer);
  batchFailed(buffer, 10_000);
  recordPending(buffer, 'festivals', 'u1', 'alice', correct, 20_000);
  dropScores(buffer, { userId: 'u1' });
  assert.deepEqual(buffer, { ...newScoreBuffer(), nextSeq: 2 });
  assert.equal(nextFlushAt(buffer), null);
});

test('nextFlushAt picks the earliest', () => {
  assert.equal(nextFlushAt(newScoreBuffer()), null);
  assert.equal(nextFlushAt({ ...newScoreBuffer(), dueAt: 5000 }), 5000);
  assert.equal(nextFlushAt({ ...newScoreBuffer(), retryAt: 7000 }), 7000);
  assert.equal(nextFlushAt({ ...newScoreBuffer(), dueAt: 5000, retryAt: 3000 }), 3000);
});

test('a failed batch is retried before the pending scores are due', () => {
  // The pending scores go only after the failed batch, so an earlier due time must not
  // bring the retry forward (that would try D1 again at every alarm).
  const buffer = newScoreBuffer();
  recordPending(buffer, 'universities', 'u1', 'alice', correct, 0);
  takeBatch(buffer);
  batchFailed(buffer, 10_000);
  recordPending(buffer, 'universities', 'u2', 'bob', correct, 20_000);
  assert.equal(buffer.dueAt, 30_000);
  assert.equal(nextFlushAt(buffer), 70_000);
  assert.equal(takeBatch(buffer).seq, 1);
});
