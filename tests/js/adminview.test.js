import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ApiError,
  GAME_TITLES,
  REASON_MAX_CHARS,
  actionFailureText,
  blocklistView,
  endFailureText,
  formatTime,
  historyView,
  idError,
  loadFailureLines,
  reasonError,
  requests,
  roomsView,
  usageView,
} from '../../games/admin/adminview.js';
import { ADMIN_REASON_MAX_CHARS } from '../../worker/limits.js';

const AT = Date.UTC(2026, 11, 10, 16, 5); // 2026-12-11 00:05 in Taipei
const GUILD = '123456789012345678';
const CHANNEL = '223456789012345678';
const USER = '323456789012345678';

test('times are shown in Taipei time', () => {
  assert.equal(formatTime(AT), '2026-12-11 00:05');
  assert.equal(formatTime(Date.UTC(2026, 0, 1, 3, 9)), '2026-01-01 11:09');
  assert.equal(formatTime(Date.UTC(2026, 11, 31, 15, 59)), '2026-12-31 23:59');
});

test('rooms: empty and ready', () => {
  assert.deepEqual(roomsView({ rooms: [] }), { state: 'empty' });
  const view = roomsView({
    rooms: [
      { code: 'abcde12345', guildId: GUILD, channelId: CHANNEL, game: 'festivals', viewers: 12, openedAt: AT },
      { code: 'fghij67890', guildId: GUILD, channelId: CHANNEL, game: null, viewers: 0, openedAt: AT },
      { code: 'klmno13579', guildId: GUILD, channelId: CHANNEL, game: null, viewers: null, openedAt: AT, error: true },
    ],
  });
  assert.deepEqual(view, {
    state: 'ready',
    rows: [
      { code: 'abcde12345', guildId: GUILD, channelId: CHANNEL, game: '全台音樂祭', viewers: '12', openedAt: '2026-12-11 00:05', error: false },
      { code: 'fghij67890', guildId: GUILD, channelId: CHANNEL, game: '未開啟', viewers: '0', openedAt: '2026-12-11 00:05', error: false },
      { code: 'klmno13579', guildId: GUILD, channelId: CHANNEL, game: '無法讀取', viewers: '無法讀取', openedAt: '2026-12-11 00:05', error: true },
    ],
  });
});

test('blocklist: empty and ready', () => {
  assert.deepEqual(blocklistView({ guilds: [], users: [] }), { state: 'empty' });
  const view = blocklistView({
    guilds: [
      { guildId: GUILD, noStart: true, reason: '名稱不當', createdAt: AT },
      { guildId: CHANNEL, noStart: false, reason: '', createdAt: AT },
    ],
    users: [],
  });
  assert.deepEqual(view, {
    state: 'ready',
    guilds: [
      { guildId: GUILD, noStart: '不能開場', reason: '名稱不當', createdAt: '2026-12-11 00:05' },
      { guildId: CHANNEL, noStart: '仍可開場', reason: '（未填）', createdAt: '2026-12-11 00:05' },
    ],
    users: [],
  });
  assert.deepEqual(blocklistView({ guilds: [], users: [{ userId: USER, reason: '<b>洗版</b>', createdAt: AT }] }), {
    state: 'ready',
    guilds: [],
    users: [{ userId: USER, reason: '<b>洗版</b>', createdAt: '2026-12-11 00:05' }],
  });
});

test('history: empty and ready', () => {
  assert.deepEqual(historyView({ rooms: [], next: null }), { state: 'empty' });
  const view = historyView({
    rooms: [
      { code: 'abcde12345', guildId: GUILD, channelId: CHANNEL, hostUserId: USER, createdAt: AT, endedAt: null },
      { code: 'fghij67890', guildId: GUILD, channelId: CHANNEL, hostUserId: '', createdAt: AT, endedAt: AT + 60_000 },
    ],
    next: 'opaque cursor',
  });
  assert.deepEqual(view, {
    state: 'ready',
    rows: [
      { code: 'abcde12345', guildId: GUILD, channelId: CHANNEL, host: USER, hostDeleted: false, createdAt: '2026-12-11 00:05', endedAt: '進行中' },
      { code: 'fghij67890', guildId: GUILD, channelId: CHANNEL, host: '已刪除', hostDeleted: true, createdAt: '2026-12-11 00:05', endedAt: '2026-12-11 00:06' },
    ],
    more: true,
  });
  const last = { code: 'x', guildId: GUILD, channelId: CHANNEL, hostUserId: USER, createdAt: AT, endedAt: AT };
  assert.equal(historyView({ rooms: [last], next: null }).more, false);
});

test('usage: empty and ready', () => {
  const idle = { shard: 0, connected: false, channels: 0, identifiesToday: 0, stopped: null };
  assert.deepEqual(usageView({ roomsToday: 0, openRooms: 0, gateway: [idle] }), { state: 'empty' });
  const view = usageView({
    roomsToday: 4,
    openRooms: 2,
    gateway: [
      { shard: 0, connected: true, channels: 2, identifiesToday: 3, stopped: null },
      { shard: 1, connected: false, channels: 1, identifiesToday: 150, stopped: 'identify-cap' },
      { shard: 2, connected: false, channels: 0, identifiesToday: 1, stopped: 4004 },
      { shard: 3, error: true },
    ],
  });
  assert.deepEqual(view, {
    state: 'ready',
    roomsToday: '4',
    openRooms: '2',
    gateway: [
      { shard: '0', connection: '已連線', channels: '2', identifies: '3', stopped: '無', error: false },
      { shard: '1', connection: '未連線', channels: '1', identifies: '150', stopped: '今天的 Identify 次數已用完', error: false },
      { shard: '2', connection: '未連線', channels: '0', identifies: '1', stopped: 'close code 4004', error: false },
      { shard: '3', connection: '無法讀取', channels: '無法讀取', identifies: '無法讀取', stopped: '無法讀取', error: true },
    ],
  });
  // Any activity, or a shard that cannot be read, is worth showing.
  assert.equal(usageView({ roomsToday: 1, openRooms: 0, gateway: [idle] }).state, 'ready');
  assert.equal(usageView({ roomsToday: 0, openRooms: 0, gateway: [{ ...idle, identifiesToday: 1 }] }).state, 'ready');
  assert.equal(usageView({ roomsToday: 0, openRooms: 0, gateway: [{ shard: 0, error: true }] }).state, 'ready');
});

test('block form input is checked as the worker checks it', () => {
  for (const id of ['12345678901234567', '12345678901234567890', ` ${GUILD} `]) assert.equal(idError(id), '', id);
  for (const id of ['', 'abc', '1234567890123456', '123456789012345678901', '12345678901234567a']) {
    assert.equal(idError(id), 'ID 要是 17 到 20 位數字。', id);
  }
  assert.equal(reasonError(''), '');
  assert.equal(reasonError('字'.repeat(REASON_MAX_CHARS)), '');
  assert.equal(reasonError('字'.repeat(REASON_MAX_CHARS + 1)), `原因最多 ${REASON_MAX_CHARS} 字。`);
});

test('the page uses the worker limit and the shell game titles', () => {
  assert.equal(REASON_MAX_CHARS, ADMIN_REASON_MAX_CHARS);
  const games = JSON.parse(readFileSync('games/shell/games.json', 'utf8'));
  const ready = Object.fromEntries(games.filter((g) => g.ready).map((g) => [g.key, g.title]));
  assert.deepEqual(GAME_TITLES, ready);
});

test('no request the page builds carries a Discord ID in its URL', () => {
  const ids = [GUILD, CHANNEL, USER];
  const built = [
    requests.rooms(),
    requests.endRoom('abcde12345'),
    requests.blocklist(),
    requests.block('guilds', { guildId: GUILD, noStart: true, reason: '' }),
    requests.block('users', { userId: USER, reason: '' }),
    requests.unblock('guilds', GUILD),
    requests.unblock('users', USER),
    requests.history(),
    requests.history('1765000000000.abcde12345'),
    requests.usage(),
  ];
  for (const { path } of built) {
    assert.ok(path.startsWith('/admin/api/'), path);
    for (const id of ids) assert.ok(!path.includes(id), `${path} contains ${id}`);
  }
  // Removing a block names the ID in the JSON body instead.
  assert.deepEqual(requests.unblock('guilds', GUILD), { path: '/admin/api/blocklist/guilds/remove', method: 'POST', body: { guildId: GUILD } });
  assert.deepEqual(requests.unblock('users', USER), { path: '/admin/api/blocklist/users/remove', method: 'POST', body: { userId: USER } });
  assert.equal(requests.history('1765000000000.abcde12345').path, '/admin/api/history?before=1765000000000.abcde12345');
  // admin.js builds no API URL of its own: every request comes from these builders.
  const page = readFileSync('games/admin/admin.js', 'utf8');
  assert.ok(!page.includes('/admin/api'), 'admin.js has its own /admin/api URL');
  assert.equal(page.match(/\bfetch\(/g)?.length, 1);
});

test('a failure without an answer from the API reads as an expired login', () => {
  const expiredAction = '操作沒有完成，登入可能已經過期，請重新整理頁面。';
  const notJson = new ApiError(404, null); // Access sent the request to its login page
  const network = new TypeError('Failed to fetch'); // a redirect fetch cannot follow
  const notOpen = new ApiError(404, { error: 'not open' });
  const forbidden = new ApiError(403, { error: 'forbidden' });
  const endFailed = new ApiError(500, { error: 'end failed' });
  const invalid = new ApiError(400, { error: 'invalid input' });

  assert.equal(notOpen.code, 'not open');
  assert.equal(notJson.code, null);
  assert.equal(endFailureText(notOpen), '這個房間已經結束了。');
  assert.equal(endFailureText(endFailed), '結束房間時發生錯誤，請稍後重新整理確認房間是否已經結束。');
  for (const err of [notJson, network]) assert.equal(endFailureText(err), expiredAction);
  // A refused request is not a room that is not open.
  assert.equal(endFailureText(forbidden), '操作失敗，請稍後再試。');
  assert.equal(endFailureText(new ApiError(404, { error: 'not found' })), '操作失敗，請稍後再試。');

  for (const err of [notJson, network]) assert.equal(actionFailureText(err), expiredAction);
  for (const err of [forbidden, invalid, endFailed]) assert.equal(actionFailureText(err), '操作失敗，請稍後再試。');

  for (const err of [notJson, network]) {
    assert.deepEqual(loadFailureLines(err), ['載入失敗，請稍後再試。', '登入可能已經過期，請重新整理頁面。']);
  }
  assert.deepEqual(loadFailureLines(new ApiError(500, { error: 'server error' })), ['載入失敗，請稍後再試。']);
});
