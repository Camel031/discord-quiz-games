import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lobbyView } from '../../games/lobby/lobbyview.js';

const NOW = Date.UTC(2026, 11, 10, 13, 0);

const room = (fields) => ({
  guildName: 'Quiz Club',
  game: 'universities',
  gameTitle: '全台大專校院',
  found: 5,
  total: 139,
  viewers: 3,
  createdAt: Date.UTC(2026, 11, 10, 12, 5),
  url: '/r/abcdefghij',
  ...fields,
});

test('empty', () => {
  assert.deepEqual(lobbyView({ rooms: [] }, NOW), { state: 'empty', rows: [] });
});

test('rows show progress and Taipei time', () => {
  const view = lobbyView({
    rooms: [
      room({ guildName: '<b>Quiz</b> Club' }),
      // 00:07 in Taipei is still the evening before in UTC.
      room({ gameTitle: '全台音樂祭', found: 0, total: 80, viewers: 0, createdAt: Date.UTC(2026, 11, 9, 16, 7), url: '/r/klmnopqrst' }),
    ],
  }, NOW);
  assert.equal(view.state, 'ready');
  assert.deepEqual(view.rows, [
    // Names stay plain strings: the page puts them in with textContent.
    { guildName: '<b>Quiz</b> Club', gameTitle: '全台大專校院', progress: '5/139', viewers: 3, openedAt: '20:05', url: '/r/abcdefghij' },
    { guildName: 'Quiz Club', gameTitle: '全台音樂祭', progress: '0/80', viewers: 0, openedAt: '00:07', url: '/r/klmnopqrst' },
  ]);
});

test('the page puts data in as text, never as html', () => {
  for (const file of ['lobby.js', 'lobbyview.js']) {
    const source = readFileSync(`games/lobby/${file}`, 'utf8');
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, file);
  }
});

test('the page links to the policy pages and the leaderboard', () => {
  const html = readFileSync('games/lobby/index.html', 'utf8');
  assert.match(html, /<html lang="zh-Hant">/);
  for (const href of ['/about/privacy.html', '/about/terms.html', '/about/credits.html', '/leaderboard/']) {
    assert.ok(html.includes(`href="${href}"`), href);
  }
});
