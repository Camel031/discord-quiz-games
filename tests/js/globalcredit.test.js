import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  globalDay, globalRows, newGlobalState, notePlayer, qualifies, scoreCopy, uncreditedPlayers,
} from '../../worker/globalcredit.js';

const stats = (points, correct, attempts = correct, repeats = 0) => ({ name: 'n', points, correct, attempts, repeats });
const everyone = new Set(['u1', 'u2', 'u3']);

/** A state whose room has had every given player answer correctly. */
function stateWith(...players) {
  const state = newGlobalState();
  for (const userId of players) notePlayer(state, userId);
  return state;
}

test('globalDay uses Taipei midnight', () => {
  assert.equal(globalDay(Date.UTC(2026, 11, 10, 15, 59)), '2026-12-10');
  assert.equal(globalDay(Date.UTC(2026, 11, 10, 16, 0)), '2026-12-11');
});

test('a new state has no players and nothing credited', () => {
  assert.deepEqual(newGlobalState(), { players: [], credited: {} });
});

test('notePlayer adds a player once', () => {
  const state = newGlobalState();
  assert.equal(notePlayer(state, 'u1'), true);
  assert.equal(notePlayer(state, 'u1'), false);
  assert.equal(notePlayer(state, 'u2'), true);
  assert.deepEqual(state.players, ['u1', 'u2']);
});

test('a room qualifies with its third player', () => {
  assert.equal(qualifies(stateWith('u1', 'u2')), false);
  assert.equal(qualifies(stateWith('u1', 'u2', 'u3')), true);
});

test('a room that qualified stays qualified when a player is forgotten', () => {
  // Ruling P-B29: the flag holds no ID, and forgetUser takes only the player out.
  assert.equal(stateWith('u1', 'u2').qualified, undefined);
  const state = stateWith('u1', 'u2', 'u3');
  assert.equal(state.qualified, true);
  state.players = state.players.filter((id) => id !== 'u3');
  assert.equal(qualifies(state), true);
  const tally = { universities: { u1: stats(2, 2), u2: stats(1, 1) } };
  assert.deepEqual(globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone }).rows, [
    { userId: 'u1', game: 'universities', points: 2, correct: 2 },
    { userId: 'u2', game: 'universities', points: 1, correct: 1 },
  ]);
  // A room stored before the flag existed is judged by its players.
  assert.equal(qualifies({ players: ['u1', 'u2', 'u3'], credited: {} }), true);
});

test('scoreCopy keeps only the points and correct guesses of a tally', () => {
  const tally = { universities: { u1: stats(2, 2, 5, 1) }, festivals: { u2: stats(1, 1) } };
  const copy = scoreCopy(tally);
  assert.deepEqual(copy, {
    universities: { u1: { points: 2, correct: 2 } },
    festivals: { u2: { points: 1, correct: 1 } },
  });
  // It stands in for the tally once the room has dropped it.
  const state = stateWith('u1', 'u2', 'u3');
  assert.deepEqual(globalRows({ state, tally: copy, eligible: true, readIds: everyone, publicIds: everyone }).rows, [
    { userId: 'u1', game: 'universities', points: 2, correct: 2 },
    { userId: 'u2', game: 'festivals', points: 1, correct: 1 },
  ]);
});

test('fewer than three players give no rows', () => {
  const state = stateWith('u1', 'u2');
  const tally = { universities: { u1: stats(2, 2), u2: stats(1, 1) } };
  const { rows, credited } = globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone });
  assert.deepEqual(rows, []);
  assert.equal(credited, state.credited);
  assert.deepEqual(state, { players: ['u1', 'u2'], credited: {} });
});

test('the third player releases every earlier point once', () => {
  const state = stateWith('u1', 'u2');
  const tally = { universities: { u1: stats(2, 2), u2: stats(1, 1, 3, 1) } };
  assert.deepEqual(globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone }).rows, []);

  tally.universities.u3 = stats(1, 1);
  notePlayer(state, 'u3');
  const first = globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone });
  assert.deepEqual(first.rows, [
    { userId: 'u1', game: 'universities', points: 2, correct: 2 },
    { userId: 'u2', game: 'universities', points: 1, correct: 1 },
    { userId: 'u3', game: 'universities', points: 1, correct: 1 },
  ]);
  assert.deepEqual(first.credited, {
    universities: { u1: { points: 2, correct: 2 }, u2: { points: 1, correct: 1 }, u3: { points: 1, correct: 1 } },
  });
  // The state is not changed; the room stores the new credited itself.
  assert.deepEqual(state.credited, {});

  state.credited = first.credited;
  assert.deepEqual(globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone }).rows, []);
});

test('private players and closed servers are skipped and not credited later', () => {
  const state = stateWith('u1', 'u2', 'u3');
  const tally = { universities: { u1: stats(1, 1), u2: stats(2, 2), u3: stats(1, 1) } };
  const privateU2 = globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: new Set(['u1', 'u3']) });
  assert.deepEqual(privateU2.rows.map((row) => row.userId), ['u1', 'u3']);
  assert.deepEqual(privateU2.credited.universities.u2, { points: 2, correct: 2 });

  // u2 goes public: the points from while they were private stay out.
  state.credited = privateU2.credited;
  assert.deepEqual(globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone }).rows, []);

  // A server without the leaderboard adds nothing, and turning it on later does not add those points.
  const closed = stateWith('u1', 'u2', 'u3');
  const off = globalRows({ state: closed, tally, eligible: false, readIds: everyone, publicIds: everyone });
  assert.deepEqual(off.rows, []);
  assert.deepEqual(off.credited, privateU2.credited);
  closed.credited = off.credited;
  assert.deepEqual(globalRows({ state: closed, tally, eligible: true, readIds: everyone, publicIds: everyone }).rows, []);
});

test('uncreditedPlayers lists the players with points past credited', () => {
  const tally = { universities: { u1: stats(2, 2), u2: stats(1, 1), u3: stats(1, 1), u4: stats(0, 0, 2) } };
  // Below the threshold nothing is credited yet, so nobody needs looking up.
  assert.deepEqual(uncreditedPlayers(stateWith('u1', 'u2'), tally), new Set());
  const state = stateWith('u1', 'u2', 'u3');
  assert.deepEqual(uncreditedPlayers(state, tally), new Set(['u1', 'u2', 'u3']));

  state.credited = { universities: { u1: { points: 2, correct: 2 }, u2: { points: 1, correct: 1 } } };
  tally.festivals = { u1: stats(1, 1) };
  assert.deepEqual(uncreditedPlayers(state, tally), new Set(['u1', 'u3']));
});

test('a player whose status was not read keeps their credited for a later call', () => {
  const state = stateWith('u1', 'u2', 'u3');
  state.credited = { universities: { u1: { points: 1, correct: 1 }, u2: { points: 1, correct: 1 } } };
  const tally = { universities: { u1: stats(2, 2), u2: stats(1, 1), u3: stats(1, 1) } };
  // Only u1 was looked up; u3 first scored while the reads were under way.
  const first = globalRows({ state, tally, eligible: true, readIds: new Set(['u1']), publicIds: new Set(['u1']) });
  assert.deepEqual(first.rows, [{ userId: 'u1', game: 'universities', points: 1, correct: 1 }]);
  assert.deepEqual(first.credited, {
    universities: { u1: { points: 2, correct: 2 }, u2: { points: 1, correct: 1 } },
  });

  // u3 was not taken for private: the call that reads them adds their point.
  state.credited = first.credited;
  const next = globalRows({ state, tally, eligible: true, readIds: new Set(['u3']), publicIds: new Set(['u3']) });
  assert.deepEqual(next.rows, [{ userId: 'u3', game: 'universities', points: 1, correct: 1 }]);
  assert.deepEqual(next.credited, {
    universities: { u1: { points: 2, correct: 2 }, u2: { points: 1, correct: 1 }, u3: { points: 1, correct: 1 } },
  });
});

test('a later call only adds the new points', () => {
  const state = stateWith('u1', 'u2', 'u3');
  const tally = { universities: { u1: stats(1, 1), u2: stats(1, 1), u3: stats(1, 1) } };
  state.credited = globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone }).credited;

  tally.universities.u1 = stats(3, 3, 5, 1);
  tally.universities.u2.attempts += 1; // a wrong guess: no new points
  tally.festivals = { u2: stats(2, 1) };
  const { rows, credited } = globalRows({ state, tally, eligible: true, readIds: everyone, publicIds: everyone });
  assert.deepEqual(rows, [
    { userId: 'u1', game: 'universities', points: 2, correct: 2 },
    { userId: 'u2', game: 'festivals', points: 2, correct: 1 },
  ]);
  assert.deepEqual(credited, {
    universities: { u1: { points: 3, correct: 3 }, u2: { points: 1, correct: 1 }, u3: { points: 1, correct: 1 } },
    festivals: { u2: { points: 2, correct: 1 } },
  });
});
