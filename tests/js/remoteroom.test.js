import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteRoom } from '../../games/shared/remoteroom.js';

class FakeWebSocket {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.sent = [];
    this.readyState = 0;
    this.closedByClient = false;
    FakeWebSocket.instances.push(this);
  }

  send(text) {
    this.sent.push(JSON.parse(text));
  }

  close() {
    this.closedByClient = true;
    this.readyState = 3;
  }

  open() {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  drop(code) {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
}

const CODE = 'abcde12345';

function gameSnapshot(key, overrides = {}) {
  return {
    key, seq: 0, now: 1000, found: [], latest: null, feed: [], scores: [],
    timer: { started: false, bankedMs: 0, runStart: null, stoppedMs: null },
    over: false, revealed: false, missed: [], hints: {}, ...overrides,
  };
}

function snapshotMessage(seq = 0, extra = {}) {
  return {
    type: 'snapshot',
    seq,
    room: { code: CODE, current: 'universities', games: ['universities', 'livehouses', 'festivals'], ended: false, serverTime: 5000 },
    games: {
      universities: gameSnapshot('universities', { seq }),
      livehouses: gameSnapshot('livehouses', { seq }),
      festivals: gameSnapshot('festivals', { seq }),
    },
    ...extra,
  };
}

function foundEvent(seq, id = 'u1') {
  return {
    type: 'event', seq, game: 'universities', kind: 'found',
    entry: { status: 'correct', who: 'Alice', text: id, gained: 1, item: { id }, hint: null },
    message: 'ok', found: 1, total: 10, scores: [['Alice', 1]], at: 1234,
  };
}

function setup(options = {}) {
  FakeWebSocket.instances = [];
  const waits = [];
  const room = createRemoteRoom({
    code: CODE,
    origin: 'https://quiz.example',
    WebSocketImpl: FakeWebSocket,
    now: () => 9000,
    schedule: (fn, ms) => waits.push({ fn, ms }),
    ...options,
  });
  const socket = () => FakeWebSocket.instances.at(-1);
  return { room, waits, socket };
}

test('hello carries the host token', () => {
  const host = setup({ token: 'secret' });
  host.socket().open();
  assert.equal(host.socket().url, `wss://quiz.example/ws/${CODE}`);
  assert.deepEqual(host.socket().sent[0], { type: 'hello', role: 'host', token: 'secret' });
  assert.equal(host.room.role, 'host');

  const viewer = setup();
  viewer.socket().open();
  assert.deepEqual(viewer.socket().sent[0], { type: 'hello', role: 'viewer' });
  assert.equal(viewer.room.role, 'viewer');
});

test('a snapshot fills every game', () => {
  const { room, socket } = setup();
  let reloads = 0;
  room.onReload(() => { reloads += 1; });
  socket().open();
  assert.equal(room.has('universities'), false);
  const message = snapshotMessage(3);
  socket().receive(message);
  assert.equal(reloads, 1);
  assert.equal(room.current, 'universities');
  for (const key of ['universities', 'livehouses', 'festivals']) {
    assert.equal(room.has(key), true);
    const { now, ...rest } = room.snapshot(key);
    const { now: _unused, ...expected } = message.games[key];
    assert.deepEqual(rest, expected);
  }
  // serverTime 5000, received at 9000 and read at 9000
  assert.equal(room.snapshot('universities').now, 5000);
});

test('the estimated server time moves with the local clock', () => {
  let clock = 9000;
  const { room, socket } = setup({ now: () => clock });
  socket().open();
  socket().receive(snapshotMessage(0));
  clock = 9750;
  assert.equal(room.snapshot('universities').now, 5750);
});

test('events update the snapshot before listeners run', () => {
  const { room, socket } = setup();
  socket().open();
  socket().receive(snapshotMessage(0));
  const seen = [];
  room.subscribe((event) => seen.push({ kind: event.kind, found: room.snapshot('universities').found.length }));
  socket().receive(foundEvent(1));
  assert.deepEqual(seen, [{ kind: 'found', found: 1 }]);
  assert.equal(room.snapshot('universities').seq, 1);
});

test('unsubscribe stops a listener', () => {
  const { room, socket } = setup();
  socket().open();
  socket().receive(snapshotMessage(0));
  let calls = 0;
  const off = room.subscribe(() => { calls += 1; });
  socket().receive(foundEvent(1));
  off();
  socket().receive(foundEvent(2, 'u2'));
  assert.equal(calls, 1);
});

test('a switch event changes current', () => {
  const { room, socket } = setup();
  socket().open();
  socket().receive(snapshotMessage(0));
  socket().receive({ type: 'event', seq: 1, game: 'festivals', kind: 'switch', current: 'festivals' });
  assert.equal(room.current, 'festivals');
});

test('a gap asks for a new snapshot', () => {
  const { room, socket } = setup();
  socket().open();
  socket().receive(snapshotMessage(0));
  let calls = 0;
  room.subscribe(() => { calls += 1; });
  socket().receive(foundEvent(1));
  socket().receive(foundEvent(3, 'u3'));
  assert.deepEqual(socket().sent.filter((m) => m.type === 'resync'), [{ type: 'resync' }]);
  socket().receive(foundEvent(4, 'u4'));
  assert.equal(calls, 1);
  assert.equal(room.snapshot('universities').found.length, 1);
  assert.equal(socket().sent.filter((m) => m.type === 'resync').length, 1);
  socket().receive(snapshotMessage(4));
  socket().receive(foundEvent(5, 'u5'));
  assert.equal(calls, 2);
});

test('reconnects back off', () => {
  const { room, waits, socket } = setup();
  const statuses = [];
  room.onStatus((text, kind) => statuses.push([text, kind]));
  socket().open();
  socket().receive(snapshotMessage(0));
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 1000);
  assert.deepEqual(statuses.at(-1), ['重新連線中…', 'off']);
  waits.at(-1).fn();
  assert.equal(FakeWebSocket.instances.length, 2);
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 2000);
  waits.at(-1).fn();
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 4000);
  waits.at(-1).fn();
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 8000);
  waits.at(-1).fn();
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 10000);
  waits.at(-1).fn();
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 10000);
  waits.at(-1).fn();
  socket().open();
  socket().receive(snapshotMessage(0));
  assert.deepEqual(statuses.at(-1), ['已連線', 'on']);
  socket().drop(1006);
  assert.equal(waits.at(-1).ms, 1000);
});

test('a full room retries after thirty seconds', () => {
  const { room, waits, socket } = setup();
  const statuses = [];
  room.onStatus((text, kind) => statuses.push([text, kind]));
  socket().open();
  socket().drop(4001);
  assert.equal(waits.at(-1).ms, 30000);
  assert.deepEqual(statuses.at(-1), ['人數已滿，稍後自動重試', 'off']);
});

test('a stale host link falls back to viewer', () => {
  const { room, waits, socket } = setup({ token: 'old' });
  const statuses = [];
  room.onStatus((text, kind) => statuses.push([text, kind]));
  socket().open();
  socket().drop(4003);
  assert.deepEqual(statuses.at(-1), ['主持人網址已失效，改用觀眾模式', 'off']);
  assert.equal(room.role, 'viewer');
  waits.at(-1).fn();
  socket().open();
  assert.deepEqual(socket().sent[0], { type: 'hello', role: 'viewer' });
  socket().receive(snapshotMessage(0));
  // The demotion stays visible after the viewer snapshot instead of a plain 已連線.
  assert.deepEqual(statuses.at(-1), ['已連線（觀眾模式）', 'on']);
  assert.equal(room.role, 'viewer');
});

test('a resync is asked again until a snapshot arrives', () => {
  const { room, waits, socket } = setup();
  socket().open();
  socket().receive(snapshotMessage(0));
  const resyncs = () => socket().sent.filter((m) => m.type === 'resync').length;
  socket().receive(foundEvent(2));
  assert.equal(resyncs(), 1);
  assert.equal(waits.at(-1).ms, 2500);
  waits.at(-1).fn();
  assert.equal(resyncs(), 2);
  assert.equal(waits.at(-1).ms, 2500);
  waits.at(-1).fn();
  assert.equal(resyncs(), 3);
  const last = waits.at(-1);
  socket().receive(snapshotMessage(2));
  last.fn();
  assert.equal(resyncs(), 3);
  assert.equal(waits.at(-1), last);
  assert.equal(room.snapshot('universities').seq, 2);
});

test('closing the socket cancels the resync retry', () => {
  const { socket, waits } = setup();
  socket().open();
  socket().receive(snapshotMessage(0));
  socket().receive(foundEvent(2));
  const retry = waits.at(-1);
  const old = socket();
  old.drop(1006);
  const count = waits.length;
  retry.fn();
  assert.equal(old.sent.filter((m) => m.type === 'resync').length, 1);
  assert.equal(waits.length, count);
});

test('an ended room stops', () => {
  const { room, waits, socket } = setup();
  const statuses = [];
  const summaries = [];
  room.onStatus((text, kind) => statuses.push([text, kind]));
  room.onEnded((summary) => summaries.push(summary));
  socket().open();
  socket().receive(snapshotMessage(0));
  const summary = { games: [{ key: 'universities', title: 'U', found: 1, total: 10, top: [] }] };
  socket().receive({ type: 'ended', summary });
  assert.deepEqual(summaries, [summary]);
  socket().drop(4004);
  assert.equal(waits.length, 0);
  assert.deepEqual(statuses.at(-1), ['房間已結束', 'off']);
});

test('a missing room stops without retrying', () => {
  const { room, waits, socket } = setup();
  socket().open();
  socket().drop(4004);
  assert.equal(waits.length, 0);
  assert.equal(room.has('universities'), false);
});

test('commands resolve by id', async () => {
  const { room, socket } = setup({ token: 'secret' });
  socket().open();
  socket().receive(snapshotMessage(0));
  const pending = room.command({ action: 'finish', game: 'universities' });
  const cmd = socket().sent.at(-1);
  assert.equal(cmd.type, 'cmd');
  assert.equal(cmd.action, 'finish');
  assert.equal(cmd.game, 'universities');
  assert.equal(typeof cmd.id, 'string');
  socket().receive({ type: 'result', id: cmd.id, result: { ok: true } });
  assert.deepEqual(await pending, { ok: true });
});

test('a command rejects on an error reply or a lost connection', async () => {
  const { room, socket } = setup({ token: 'secret' });
  socket().open();
  const first = room.command({ action: 'start', game: 'universities' });
  socket().receive({ type: 'error', id: socket().sent.at(-1).id, message: 'nope' });
  await assert.rejects(first, /nope/);
  const second = room.command({ action: 'start', game: 'universities' });
  socket().drop(1006);
  await assert.rejects(second);
});

test('viewers cannot send commands', async () => {
  const { room, socket } = setup();
  socket().open();
  await assert.rejects(room.command({ action: 'finish' }), { message: 'viewers cannot send commands' });
  assert.equal(socket().sent.length, 1);
});

test('close stops reconnecting', () => {
  const { room, waits, socket } = setup();
  socket().open();
  const ws = socket();
  room.close();
  assert.equal(ws.closedByClient, true);
  ws.drop(1000);
  assert.equal(waits.length, 0);
});
