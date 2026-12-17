import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWindowLimiter } from '../../worker/ratelimit.js';

test('a key gets limit messages per window and the window slides', () => {
  const limiter = createWindowLimiter({ limit: 8, windowMs: 10000 });
  for (let t = 0; t < 8; t += 1) assert.equal(limiter.allow('p', t), true, `t=${t}`);
  assert.equal(limiter.allow('p', 8), false);
  assert.equal(limiter.allow('p', 10000), true);
});

test('refused calls do not count into the window', () => {
  const limiter = createWindowLimiter({ limit: 2, windowMs: 100 });
  assert.equal(limiter.allow('p', 0), true);
  assert.equal(limiter.allow('p', 1), true);
  for (let t = 2; t < 50; t += 1) assert.equal(limiter.allow('p', t), false);
  // Only the two allowed calls are in the window, so t=100 frees one slot.
  assert.equal(limiter.allow('p', 100), true);
  assert.equal(limiter.allow('p', 101), true);
  assert.equal(limiter.allow('p', 102), false);
});

test('prune forgets the keys whose window has passed and keeps the rest', () => {
  const limiter = createWindowLimiter({ limit: 1, windowMs: 1000 });
  assert.equal(limiter.allow('a', 0), true);
  assert.equal(limiter.allow('b', 500), true);
  assert.equal(limiter.prune(999), 2);
  assert.equal(limiter.prune(1000), 1);
  // b keeps its window: it is still refused until 1500.
  assert.equal(limiter.allow('b', 1200), false);
  assert.equal(limiter.prune(1500), 0);
  assert.equal(limiter.allow('a', 1500), true);
});

test('keys do not affect each other', () => {
  const limiter = createWindowLimiter({ limit: 1, windowMs: 1000 });
  assert.equal(limiter.allow('a', 0), true);
  assert.equal(limiter.allow('a', 1), false);
  assert.equal(limiter.allow('b', 1), true);
});
