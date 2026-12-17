import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { boardView } from '../../games/leaderboard/board.js';

const rows = (...names) => names.map((name, i) => ({ name, points: 10 - i, correct: 5 - i }));

test('empty data is empty', () => {
  assert.deepEqual(boardView({ updatedAt: 1, total: { title: '總分榜', rows: [] }, games: [] }), { state: 'empty', sections: [] });
  const noRows = { updatedAt: 1, total: { title: '總分榜', rows: [] }, games: [{ key: 'universities', title: '全台大專校院', rows: [] }] };
  assert.equal(boardView(noRows).state, 'empty');
});

test('sections keep the order and ranks', () => {
  const view = boardView({
    updatedAt: 1,
    total: { title: '總分榜', rows: rows('Ann', 'Bo') },
    games: [
      { key: 'universities', title: '全台大專校院', rows: rows('Cy') },
      { key: 'livehouses', title: '全台 live house', rows: [] },
      { key: 'festivals', title: '全台音樂祭', rows: rows('Di', '<b>x</b>') },
    ],
  });
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.sections.map((s) => s.title), ['總分榜', '全台大專校院', '全台音樂祭']);
  assert.deepEqual(view.sections[0].rows, [
    { rank: 1, name: 'Ann', points: 10, correct: 5 },
    { rank: 2, name: 'Bo', points: 9, correct: 4 },
  ]);
  // Names stay plain strings: the page puts them in with textContent.
  assert.equal(view.sections[2].rows[1].name, '<b>x</b>');
});

test('the page puts data in as text, never as html', () => {
  for (const file of ['leaderboard.js', 'board.js']) {
    const source = readFileSync(`games/leaderboard/${file}`, 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, file);
  }
});