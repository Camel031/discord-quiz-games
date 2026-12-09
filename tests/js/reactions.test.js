import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REACTIONS, newReactionQueue, enqueue, takeReady, retryLater, blockFor,
} from '../../worker/reactions.js';
import { REACTION_BURST, REACTION_QUEUE_SIZE } from '../../worker/limits.js';

const item = (n, status = 'correct') => ({ channelId: 'c', messageId: `m${n}`, status });
const items = (count, status = 'correct', from = 0) => Array.from({ length: count }, (_, i) => item(from + i, status));

test('REACTIONS match bot.py', () => {
  assert.deepEqual(REACTIONS, { correct: '✅', already: '😭', wrong: '❌' });
});

test('a new queue is plain JSON with a full burst of tokens', () => {
  const queue = newReactionQueue(5);
  assert.deepEqual(queue, { tokens: REACTION_BURST, at: 5, items: [], pausedUntil: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(queue)), queue);
});

test('the burst goes out at once, then tokens come back at 1.5 per second', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(5));
  const first = takeReady(queue, 0);
  assert.deepEqual(first.ready.map((i) => i.messageId), ['m0', 'm1', 'm2']);
  assert.equal(first.nextAt, 667);
  assert.equal(queue.items.length, 2);

  assert.deepEqual(takeReady(queue, 666).ready, []);
  const second = takeReady(queue, 667);
  assert.deepEqual(second.ready.map((i) => i.messageId), ['m3']);
  assert.equal(second.nextAt, 1334);
});

test('an empty queue has no next time', () => {
  const queue = newReactionQueue(0);
  assert.deepEqual(takeReady(queue, 0), { ready: [], nextAt: null });
});

test('tokens never pile up past the burst', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(10));
  assert.equal(takeReady(queue, 60_000).ready.length, REACTION_BURST);
});

test('a full queue drops the lowest-priority, oldest item', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, [item('w', 'wrong')]);
  enqueue(queue, items(REACTION_QUEUE_SIZE, 'correct'));
  assert.equal(queue.items.length, REACTION_QUEUE_SIZE);
  assert.equal(queue.items.some((i) => i.status === 'wrong'), false);

  const other = newReactionQueue(0);
  enqueue(other, [item('a1', 'already'), item('w1', 'wrong'), item('w2', 'wrong')]);
  enqueue(other, items(REACTION_QUEUE_SIZE - 2, 'correct'));
  // Over the limit by one: the oldest wrong (w1) goes first.
  assert.equal(other.items.length, REACTION_QUEUE_SIZE);
  assert.deepEqual(other.items.filter((i) => i.status !== 'correct').map((i) => i.messageId), ['ma1', 'mw2']);
});

test('with only correct items the oldest is dropped', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(REACTION_QUEUE_SIZE + 1));
  assert.equal(queue.items.length, REACTION_QUEUE_SIZE);
  assert.equal(queue.items[0].messageId, 'm1');
});

test('retryLater puts the item back first and pauses', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(2));
  const [taken] = takeReady(queue, 0).ready;
  retryLater(queue, taken, 100, 1500);
  assert.equal(queue.items[0].messageId, taken.messageId);
  assert.equal(queue.pausedUntil, 1600);
});

test('retryLater: the same item comes out exactly at now + retryAfterMs', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(1));
  const [taken] = takeReady(queue, 0).ready;
  retryLater(queue, taken, 1000, 1500);
  assert.deepEqual(takeReady(queue, 2499).ready, []);
  assert.deepEqual(takeReady(queue, 2500).ready, [taken]);
});

test('while paused nextAt is the end of the pause', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(1));
  blockFor(queue, 0, 5000);
  enqueue(queue, items(1));
  assert.equal(takeReady(queue, 10).nextAt, 5000);
});

test('blockFor empties the queue and pauses', () => {
  const queue = newReactionQueue(0);
  enqueue(queue, items(5));
  blockFor(queue, 100, 600_000);
  assert.deepEqual(queue.items, []);
  assert.equal(queue.pausedUntil, 600_100);
  assert.deepEqual(takeReady(queue, 200), { ready: [], nextAt: null });
});
