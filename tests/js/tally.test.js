import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropFromTally, isEmptyTally, mergeTally, recordGuess, topPlayers, topRepeats } from '../../worker/tally.js';

const result = (gained, status) => ({ gained, status });
const stats = (tally, game, id) => {
  const { name, points, correct, attempts, repeats } = tally[game][id];
  return { name, points, correct, attempts, repeats };
};

test('record counts points and attempts (test_record_counts_points_and_attempts)', () => {
  const tally = {};
  recordGuess(tally, 'tra', '1', 'alice', result(3, 'correct'));
  recordGuess(tally, 'tra', '1', 'alice', result(0, 'wrong'));
  assert.deepEqual(stats(tally, 'tra', '1'), { name: 'alice', points: 3, correct: 1, attempts: 2, repeats: 0 });
});

test('repeats are counted and ranked (test_repeats_are_counted_and_ranked)', () => {
  const tally = {};
  recordGuess(tally, 'tra', '1', 'alice', result(0, 'already'));
  recordGuess(tally, 'tra', '2', 'bob', result(0, 'already'));
  recordGuess(tally, 'tra', '2', 'bob', result(0, 'already'));
  recordGuess(tally, 'tra', '2', 'bob', result(0, 'wrong'));
  recordGuess(tally, 'tra', '3', 'carol', result(1, 'correct'));
  assert.deepEqual(topRepeats(tally, 'tra', 10).map((s) => [s.name, s.repeats]), [['bob', 2], ['alice', 1]]);
  // Players with only repeats have no points and stay off the main ranking.
  assert.deepEqual(topPlayers(tally, 'tra', 10).map((s) => s.name), ['carol']);
});

test('games are scored separately (test_games_are_scored_separately)', () => {
  const tally = {};
  recordGuess(tally, 'taipei-cities', '1', 'alice', result(5, 'correct'));
  recordGuess(tally, 'tra', '2', 'bob', result(1, 'correct'));
  assert.deepEqual(topPlayers(tally, 'taipei-cities', 10).map((s) => s.name), ['alice']);
  assert.deepEqual(topPlayers(tally, 'tra', 10).map((s) => s.name), ['bob']);
  assert.deepEqual(topPlayers(tally, 'metro', 10), []);
});

test('top orders by points, then correct, then fewest tries (test_top_orders_by_points_then_correct)', () => {
  const tally = {};
  recordGuess(tally, 'tra', '1', 'alice', result(1, 'correct'));
  recordGuess(tally, 'tra', '1', 'alice', result(1, 'correct'));
  recordGuess(tally, 'tra', '2', 'bob', result(2, 'correct'));
  recordGuess(tally, 'tra', '3', 'carol', result(0, 'wrong'));
  assert.deepEqual(topPlayers(tally, 'tra', 10).map((s) => s.name), ['alice', 'bob']);

  // Same points and correct count: fewer tries ranks first.
  recordGuess(tally, 'tra', '4', 'dan', result(2, 'correct'));
  recordGuess(tally, 'tra', '4', 'dan', result(0, 'wrong'));
  recordGuess(tally, 'tra', '2', 'bob', result(0, 'wrong'));
  assert.deepEqual(topPlayers(tally, 'tra', 10).map((s) => s.name), ['alice', 'bob', 'dan']);
});

test('the name follows the latest guess, and n limits the list', () => {
  const tally = {};
  recordGuess(tally, 'tra', '1', 'old', result(1, 'correct'));
  recordGuess(tally, 'tra', '1', 'new', result(0, 'wrong'));
  recordGuess(tally, 'tra', '2', 'bob', result(1, 'correct'));
  assert.equal(tally.tra['1'].name, 'new');
  assert.equal(topPlayers(tally, 'tra', 1).length, 1);
});

test('the tally survives a JSON round trip', () => {
  const tally = {};
  recordGuess(tally, 'tra', '1', 'alice', result(2, 'correct'));
  assert.deepEqual(JSON.parse(JSON.stringify(tally)), tally);
});

// Expected orders come from scores.Scoreboard.top and top_repeats (Python) run on the same records.
test('ties keep insertion order with snowflake-sized ids, like scores.py', () => {
  const ids = {
    zed: '900000000000000003', amy: '100000000000000002', bob: '500000000000000001',
    cat: '300000000000000004', dan: '700000000000000005',
  };
  const tally = {};
  const rec = (name, gained, status) => recordGuess(tally, 'g', ids[name], name, { gained, status });
  rec('zed', 2, 'correct');
  rec('amy', 2, 'correct');
  rec('bob', 1, 'correct');
  rec('bob', 1, 'correct');
  rec('cat', 2, 'correct');
  rec('cat', 0, 'wrong');
  rec('dan', 0, 'already');
  rec('zed', 0, 'already');
  rec('amy', 0, 'already');
  rec('bob', 0, 'already');
  rec('cat', 0, 'already');
  // All four have 2 points; bob has more correct, zed and amy tie on tries and keep insertion order.
  assert.deepEqual(topPlayers(tally, 'g', 10).map((s) => s.name), ['bob', 'zed', 'amy', 'cat']);
  assert.deepEqual(topRepeats(tally, 'g', 10).map((s) => s.name), ['zed', 'amy', 'bob', 'cat', 'dan']);
});

test('mergeTally adds the counts and keeps the newer name', () => {
  const into = { g: { 1: { name: 'old', points: 2, correct: 1, attempts: 3, repeats: 0 } } };
  const from = {
    g: { 1: { name: 'new', points: 1, correct: 1, attempts: 1, repeats: 2 }, 2: { name: 'bob', points: 5, correct: 2, attempts: 2, repeats: 0 } },
    h: { 1: { name: 'new', points: 1, correct: 0, attempts: 1, repeats: 0 } },
  };
  const merged = mergeTally(into, from);
  assert.equal(merged, into);
  assert.deepEqual(into.g['1'], { name: 'new', points: 3, correct: 2, attempts: 4, repeats: 2 });
  assert.deepEqual(into.g['2'], from.g['2']);
  assert.deepEqual(into.h['1'], from.h['1']);
  // The merged-in stats are copies, not shared with the source.
  into.g['2'].points = 99;
  assert.equal(from.g['2'].points, 5);
});

test('isEmptyTally', () => {
  assert.equal(isEmptyTally({}), true);
  assert.equal(isEmptyTally({ universities: {} }), true);
  assert.equal(isEmptyTally({ universities: { 1: { name: 'a', points: 0, correct: 0, attempts: 0, repeats: 0 } } }), false);
});

test('dropFromTally by game, by user and both', () => {
  const build = () => {
    const tally = {};
    recordGuess(tally, 'a', '1', 'x', result(1, 'correct'));
    recordGuess(tally, 'a', '2', 'y', result(1, 'correct'));
    recordGuess(tally, 'b', '1', 'x', result(1, 'correct'));
    return tally;
  };
  let tally = build();
  assert.equal(dropFromTally(tally, { game: 'a' }), tally);
  assert.deepEqual(Object.keys(tally), ['b']);

  tally = build();
  dropFromTally(tally, { userId: '1' });
  assert.deepEqual(Object.keys(tally.a), ['2']);
  assert.equal(isEmptyTally({ b: tally.b }), true);

  tally = build();
  dropFromTally(tally, { game: 'a', userId: '1' });
  assert.deepEqual(Object.keys(tally.a), ['2']);
  assert.deepEqual(Object.keys(tally.b), ['1']);

  tally = build();
  dropFromTally(tally, {});
  assert.deepEqual(tally, {});
});
