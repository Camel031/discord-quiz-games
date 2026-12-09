import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  safeName, rankingText, GAME_LABELS, leaderboardText, FINAL_STANDINGS, roomSummaryText,
} from '../../worker/texts.js';
import { recordGuess } from '../../worker/tally.js';

test('safeName replaces backticks', () => {
  assert.equal(safeName('A`b'), "A'b");
});

test('rankingText with no rows', () => {
  assert.equal(rankingText('X leaderboard', []), 'X leaderboard\nNo correct answers yet.');
});

test('rankingText with one row', () => {
  assert.equal(
    rankingText('X leaderboard', [{ name: 'A`b', points: 3, correct: 3, attempts: 4 }]),
    "X leaderboard\n```\n 1. A'b  3 pts  (3 correct / 4 tries)\n```",
  );
});

test('game labels match bot.py', () => {
  assert.deepEqual(GAME_LABELS, {
    universities: 'Taiwan universities',
    festivals: 'Taiwan music festivals',
    livehouses: 'Taiwan live houses',
  });
});

test('FINAL_STANDINGS matches bot.py', () => {
  assert.equal(FINAL_STANDINGS, 'Everything unlocked! Final standings:\n');
});

// Expected strings below come from bot.GuessBot.leaderboard_text, run in Python on the same data.
function sampleTally() {
  const tally = {};
  const rec = (id, name, gained, status) => recordGuess(tally, 'universities', id, name, { gained, status });
  rec('1', 'Al`ice', 2, 'correct');
  rec('1', 'Al`ice', 1, 'correct');
  rec('1', 'Al`ice', 0, 'wrong');
  rec('2', 'Bob', 1, 'correct');
  rec('2', 'Bob', 0, 'already');
  for (let i = 0; i < 3; i += 1) rec('3', 'Cy', 0, 'already');
  rec('4', 'Dee', 0, 'already');
  return tally;
}

const BOARD = " 1. Al'ice  3 pts  (2 correct / 3 tries)\n 2. Bob  1 pts  (1 correct / 2 tries)";
const REPEATS = '😭 Already unlocked by someone else\n```\n 1. Cy  3 times\n 2. Bob  1 time\n 3. Dee  1 time\n```';

test('leaderboardText with progress and repeats', () => {
  assert.equal(
    leaderboardText('universities', sampleTally(), [7, 20]),
    `Taiwan universities leaderboard (unlocked 7/20)\n\`\`\`\n${BOARD}\n\`\`\`\n${REPEATS}`,
  );
});

test('leaderboardText without progress leaves the count out', () => {
  assert.equal(
    leaderboardText('universities', sampleTally(), null),
    `Taiwan universities leaderboard\n\`\`\`\n${BOARD}\n\`\`\`\n${REPEATS}`,
  );
});

test('leaderboardText skips the repeats section when nobody repeated', () => {
  const tally = {};
  recordGuess(tally, 'festivals', '1', 'A', { gained: 1, status: 'correct' });
  assert.equal(
    leaderboardText('festivals', tally, null),
    'Taiwan music festivals leaderboard\n```\n 1. A  1 pts  (1 correct / 1 tries)\n```',
  );
  assert.equal(leaderboardText('livehouses', {}, [0, 5]), 'Taiwan live houses leaderboard (unlocked 0/5)\nNo correct answers yet.');
});

test('roomSummaryText lists each game with its top players', () => {
  const summary = {
    games: [
      { key: 'universities', title: 'Uni title', found: 7, total: 20, top: [{ name: 'A', points: 3, correct: 3, attempts: 4 }] },
      { key: 'festivals', found: 0, total: 5, top: [] },
    ],
  };
  assert.equal(
    roomSummaryText(summary),
    'Room ended. Results:\n'
      + 'Uni title leaderboard (unlocked 7/20)\n```\n 1. A  3 pts  (3 correct / 4 tries)\n```\n'
      + 'Taiwan music festivals leaderboard (unlocked 0/5)\nNo correct answers yet.',
  );
});
