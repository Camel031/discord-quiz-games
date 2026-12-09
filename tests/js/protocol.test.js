import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME_KEYS, GAMES, gameByKey } from '../../worker/games.js';
import { HOST_ACTIONS, parseClientMessage, snapshotMessage } from '../../worker/protocol.js';
import { CLIENT_MESSAGE_MAX_CHARS } from '../../worker/limits.js';

const parse = (value) => parseClientMessage(JSON.stringify(value));

test('the three finished games, titled as in the shell', () => {
  assert.deepEqual(GAME_KEYS, ['universities', 'livehouses', 'festivals']);
  assert.deepEqual(GAMES.map((g) => g.title), ['全台大專校院', '全台 live house', '全台音樂祭']);
  for (const game of GAMES) {
    assert.equal(game.rules.key, game.key);
    assert.ok(game.answers, game.key);
  }
  assert.equal(gameByKey('festivals').key, 'festivals');
  assert.equal(gameByKey('world'), null);
});

test('host actions', () => {
  assert.deepEqual(HOST_ACTIONS, ['switch', 'start', 'finish', 'reveal', 'restart', 'hint', 'guess']);
});

test('hello as a viewer or a host', () => {
  assert.deepEqual(parse({ type: 'hello', role: 'viewer' }), { type: 'hello', role: 'viewer' });
  assert.deepEqual(parse({ type: 'hello', role: 'viewer', token: 'abc' }), { type: 'hello', role: 'viewer' });
  assert.deepEqual(parse({ type: 'hello', role: 'host', token: 'abc' }), { type: 'hello', role: 'host', token: 'abc' });
  assert.deepEqual(parse({ type: 'hello', role: 'host' }), { type: 'hello', role: 'host' });
});

test('ping and resync', () => {
  assert.deepEqual(parse({ type: 'ping' }), { type: 'ping' });
  assert.deepEqual(parse({ type: 'resync' }), { type: 'resync' });
});

test('commands keep only the known fields', () => {
  assert.deepEqual(parse({ type: 'cmd', id: '1', action: 'start' }), { type: 'cmd', id: '1', action: 'start' });
  assert.deepEqual(parse({ type: 'cmd', id: '2', action: 'switch', game: 'festivals', extra: 1 }), {
    type: 'cmd', id: '2', action: 'switch', game: 'festivals',
  });
  assert.deepEqual(parse({ type: 'cmd', id: '3', action: 'hint', game: 'festivals', item: 'FE-A-001' }), {
    type: 'cmd', id: '3', action: 'hint', game: 'festivals', item: 'FE-A-001',
  });
  assert.deepEqual(parse({ type: 'cmd', id: '4', action: 'guess', text: '臺大' }), {
    type: 'cmd', id: '4', action: 'guess', text: '臺大',
  });
  for (const action of HOST_ACTIONS) assert.equal(parse({ type: 'cmd', id: 'x', action }).action, action);
});

test('anything else is null', () => {
  assert.equal(parseClientMessage('not json'), null);
  assert.equal(parseClientMessage(''), null);
  assert.equal(parseClientMessage('null'), null);
  assert.equal(parseClientMessage('[]'), null);
  assert.equal(parseClientMessage('"hello"'), null);
  assert.equal(parseClientMessage(42), null);
  assert.equal(parse({ type: 'dance' }), null);
  assert.equal(parse({ role: 'viewer' }), null);
  assert.equal(parse({ type: 'hello', role: 'admin' }), null);
  assert.equal(parse({ type: 'hello', role: 'host', token: 7 }), null);
  assert.equal(parse({ type: 'cmd', id: '1', action: 'explode' }), null);
  assert.equal(parse({ type: 'cmd', id: '1', action: 'toString' }), null);
  assert.equal(parse({ type: 'cmd', id: 1, action: 'start' }), null);
  assert.equal(parse({ type: 'cmd', action: 'start' }), null);
  assert.equal(parse({ type: 'cmd', id: '1', action: 'switch', game: 3 }), null);
  assert.equal(parse({ type: 'cmd', id: '1', action: 'hint', item: ['FE-A-001'] }), null);
  assert.equal(parse({ type: 'cmd', id: '1', action: 'guess', text: null }), null);
});

test('a message over the size limit is null', () => {
  const text = 'a'.repeat(CLIENT_MESSAGE_MAX_CHARS);
  const long = JSON.stringify({ type: 'cmd', id: '1', action: 'guess', text });
  assert.ok(long.length > CLIENT_MESSAGE_MAX_CHARS);
  assert.equal(parseClientMessage(long), null);
  const fits = JSON.stringify({ type: 'cmd', id: '1', action: 'guess', text: '' });
  assert.equal(parseClientMessage(fits.padEnd(CLIENT_MESSAGE_MAX_CHARS, ' ')).action, 'guess');
});

test('a snapshot carries every game and the room', () => {
  const room = { seq: 5, current: 'festivals', snapshot: (key) => ({ key, seq: 5 }) };
  const message = snapshotMessage(room, { code: 'abcde12345' }, 1234);
  assert.deepEqual(message, {
    type: 'snapshot',
    seq: 5,
    room: { code: 'abcde12345', current: 'festivals', games: GAME_KEYS, ended: false, serverTime: 1234 },
    games: {
      universities: { key: 'universities', seq: 5 },
      livehouses: { key: 'livehouses', seq: 5 },
      festivals: { key: 'festivals', seq: 5 },
    },
  });
});
