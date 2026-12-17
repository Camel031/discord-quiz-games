import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  safeName, rankingText, GAME_LABELS, leaderboardText, leaderboardFromRows, allGamesLeaderboardText,
  FINAL_STANDINGS, roomSummaryMessages, globalLeaderboardMessages,
} from '../../worker/texts.js';
import { recordGuess, topPlayers, topRepeats } from '../../worker/tally.js';

const DISCORD_MAX = 2000;

test('safeName replaces backticks', () => {
  assert.equal(safeName('A`b'), "A'b");
});

test('safeName shortens names over 32 characters with an ellipsis', () => {
  assert.equal(safeName('x'.repeat(32)), 'x'.repeat(32));
  assert.equal(safeName('x'.repeat(40)), `${'x'.repeat(31)}…`);
  // Characters, not UTF-16 units: an emoji is never cut in half.
  const short = safeName('😀'.repeat(40));
  assert.equal([...short].length, 32);
  assert.equal(short, `${'😀'.repeat(31)}…`);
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

test('leaderboardFromRows matches leaderboardText', () => {
  const tally = sampleTally();
  const top = topPlayers(tally, 'universities', 10);
  const repeats = topRepeats(tally, 'universities', 10);
  assert.ok(repeats.length > 0);
  assert.equal(
    leaderboardFromRows('universities', top, repeats, [7, 20]),
    leaderboardText('universities', tally, [7, 20]),
  );
  assert.equal(
    leaderboardFromRows('universities', top, repeats),
    leaderboardText('universities', tally, null),
  );
});

test('allGamesLeaderboardText titles the all-games board', () => {
  assert.equal(allGamesLeaderboardText([]), 'All games leaderboard\nNo correct answers yet.');
  assert.equal(
    allGamesLeaderboardText([{ name: 'A', points: 3, correct: 3, attempts: 4 }]),
    'All games leaderboard\n```\n 1. A  3 pts  (3 correct / 4 tries)\n```',
  );
});

test('roomSummaryMessages lists each game with its top players in one message', () => {
  const summary = {
    games: [
      { key: 'universities', title: 'Uni title', found: 7, total: 20, top: [{ name: 'A', points: 3, correct: 3, attempts: 4 }] },
      { key: 'festivals', found: 0, total: 5, top: [] },
    ],
  };
  assert.deepEqual(roomSummaryMessages(summary), [
    'Room ended. Results:\n'
      + 'Uni title leaderboard (unlocked 7/20)\n```\n 1. A  3 pts  (3 correct / 4 tries)\n```\n'
      + 'Taiwan music festivals leaderboard (unlocked 0/5)\nNo correct answers yet.',
  ]);
});

test('a long summary is split into one message per game, each within the Discord limit', () => {
  const top = Array.from({ length: 10 }, (_, i) => ({
    name: `${i}${'長'.repeat(99)}`, points: 99999, correct: 99999, attempts: 999999,
  }));
  const summary = {
    games: [
      { key: 'universities', title: '全台大專校院', found: 139, total: 139, top },
      { key: 'livehouses', title: '全台 Live House', found: 50, total: 105, top },
      { key: 'festivals', title: '台灣音樂祭', found: 9, total: 142, top },
    ],
  };
  const messages = roomSummaryMessages(summary);
  assert.equal(messages.length, 3);
  assert.ok(messages[0].startsWith('Room ended. Results:\n全台大專校院 leaderboard (unlocked 139/139)\n'));
  assert.ok(messages[1].startsWith('全台 Live House leaderboard (unlocked 50/105)\n'));
  assert.ok(messages[2].startsWith('台灣音樂祭 leaderboard (unlocked 9/142)\n'));
  for (const message of messages) {
    assert.ok(message.length <= DISCORD_MAX, `${message.length} characters`);
    assert.ok(message.includes(`${'長'.repeat(30)}…`));
    assert.ok(!message.includes('長'.repeat(32)));
  }
});

test('final standings with long names stay within the Discord limit', () => {
  const tally = {};
  for (let i = 0; i < 10; i += 1) {
    const name = `${i}${'x'.repeat(200)}`;
    recordGuess(tally, 'universities', `p${i}`, name, { gained: 99999, status: 'correct' });
    recordGuess(tally, 'universities', `r${i}`, `r${name}`, { gained: 0, status: 'already' });
  }
  const text = FINAL_STANDINGS + leaderboardText('universities', tally, [139, 139]);
  assert.ok(text.length <= DISCORD_MAX, `${text.length} characters`);
  assert.ok(!text.includes('x'.repeat(32)));
});

test('global leaderboard text', () => {
  const header = 'Cross-server leaderboard: all games';
  const rows = [
    { name: 'A`b', points: 30, correct: 12 },
    { name: 'Carol', points: 5, correct: 5 },
  ];
  assert.deepEqual(globalLeaderboardMessages([{ header, rows }]), [
    `${header}\n\`\`\`\n 1. A'b  30 pts  (12 correct)\n 2. Carol  5 pts  (5 correct)\n\`\`\``,
  ]);
  assert.deepEqual(globalLeaderboardMessages([{ header, rows: [] }]), [`${header}\nNo one is on the board yet.`]);
});

test('a long global leaderboard is split per board', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ name: `${i}${'長'.repeat(99)}`, points: 99999, correct: 99999 }));
  const boards = ['all games', 'Taiwan universities', 'Taiwan live houses', 'Taiwan music festivals'].map((label) => ({
    header: `Cross-server leaderboard: ${label}`,
    rows,
  }));
  const messages = globalLeaderboardMessages(boards);
  assert.equal(messages.length, 4);
  boards.forEach((board, i) => assert.ok(messages[i].startsWith(`${board.header}\n`)));
  for (const message of messages) assert.ok(message.length <= DISCORD_MAX, `${message.length} characters`);
});