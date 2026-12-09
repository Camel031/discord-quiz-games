import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordGuess, topPlayers, topRepeats } from '../../worker/tally.js';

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
