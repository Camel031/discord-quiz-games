import { env } from 'cloudflare:workers';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GATEWAY_URL, INTENTS, nextUtcDayAt, utcDay } from '../../worker/gatewaycore.js';
import { GATEWAY_CHECK_MS, IDENTIFY_DAILY_BUDGET, ROOM_ERASE_BATCH } from '../../worker/limits.js';
import { cleanupGuilds } from '../../worker/privacy.js';
import { openRoom, roomName } from '../../worker/registry.js';
import { applyScoreBatch } from '../../worker/scores.js';
import { applySchema, waitFor } from './helpers.js';

beforeAll(() => applySchema(env.DB));

/** A stand-in for the outbound WebSocket: records what is sent and closed, fires events on demand. */
class FakeSocket {
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.closeCalls = [];
    this.listeners = {};
  }

  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }

  send(text) {
    this.sent.push(JSON.parse(text));
  }

  close(code, reason) {
    this.closeCalls.push([code, reason]);
  }

  emit(type, event) {
    for (const fn of this.listeners[type] ?? []) fn(event);
  }

  receive(payload) {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

/** Give the gateway object a token and a fake socket factory; returns the sockets it opens. */
async function useFakeSockets(stub) {
  const sockets = [];
  await runInDurableObject(stub, (instance) => {
    instance.env = Object.create(instance.env, { DISCORD_TOKEN: { value: 'test-token' } });
    instance.openSocket = (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    };
  });
  return sockets;
}

// Socket events reach the object from its own context in production, so the tests fire them from inside it.
const receive = (stub, socket, payload) => runInDurableObject(stub, () => socket.receive(payload));
const hello = (stub, socket, heartbeatMs = 60_000) => receive(stub, socket, { op: 10, d: { heartbeat_interval: heartbeatMs } });
const ready = (stub, socket) =>
  receive(stub, socket, { op: 0, t: 'READY', s: 1, d: { session_id: 'sess-1', resume_gateway_url: 'wss://resume.example' } });

// Pretend the next heartbeat is due now.
const beatIsDue = (stub) =>
  runInDurableObject(stub, (instance) => {
    instance.session = { ...instance.session, nextBeatAt: 0 };
  });

describe('gateway durable object', () => {
  it('register connects and identifies', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-identify');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000001', '2000000000000000001');
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe(GATEWAY_URL);
    await hello(stub, sockets[0]);
    expect(sockets[0].sent[0].op).toBe(2);
    expect(sockets[0].sent[0].d.intents).toBe(INTENTS);
    expect(INTENTS).toBe(33281);
    expect(sockets[0].sent[0].d.token).toBe('test-token');
  });

  it('messages in a room channel reach the room', async () => {
    const guildId = '1000000000000000002';
    const channelId = '2000000000000000002';
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now: Date.now() });
    const room = env.ROOM.getByName(roomName(guildId, channelId));
    await room.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now: Date.now() });

    const stub = env.GATEWAY.getByName('gateway:test-forward');
    const sockets = await useFakeSockets(stub);
    // With jitter 0.5 the Hello alarm lands 15 s out, after the wait below.
    await runInDurableObject(stub, (instance) => {
      instance.random = () => 0.5;
    });
    await stub.register(guildId, channelId);
    await hello(stub, sockets[0]);
    await ready(stub, sockets[0]);
    const message = (id, channel_id, content) => ({
      op: 0,
      t: 'MESSAGE_CREATE',
      s: 2,
      d: { id, guild_id: guildId, channel_id, content, author: { id: 'u1', username: 'alice' } },
    });
    await receive(stub, sockets[0], message('m1', channelId, '臺大'));
    await receive(stub, sockets[0], message('m2', '2999999999999999999', '臺大'));

    await waitFor(async () => (await room.info()).found.universities === 1);
    expect(await stub.status()).toMatchObject({ connected: true, channels: 1, received: 2, forwarded: 1, dropped: 1 });
  });

  it('the last unregister disconnects', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-unregister');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000003', '2000000000000000003');
    await stub.register('1000000000000000003', '2000000000000000004');
    await stub.unregister('1000000000000000003', '2000000000000000003');
    expect(sockets[0].closeCalls).toEqual([]);
    await stub.unregister('1000000000000000003', '2000000000000000004');
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([1000]);
    expect(await runInDurableObject(stub, (instance, state) => state.storage.getAlarm())).toBeNull();
    expect((await stub.status()).connected).toBe(false);
  });

  it('a restarted gateway resumes', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-resume');
    const first = await useFakeSockets(stub);
    await stub.register('1000000000000000004', '2000000000000000005');
    await hello(stub, first[0]);
    await ready(stub, first[0]);

    await evictDurableObject(stub);
    const second = await useFakeSockets(stub);
    await stub.register('1000000000000000004', '2000000000000000005');
    expect(second).toHaveLength(1);
    expect(second[0].url).toContain('wss://resume.example');
    await hello(stub, second[0]);
    expect(second[0].sent[0].op).toBe(6);
    expect(second[0].sent[0].d.session_id).toBe('sess-1');
  });

  it('a missed heartbeat ack reconnects', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-zombie');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000005', '2000000000000000006');
    await hello(stub, sockets[0]);
    sockets[0].sent.length = 0;

    await beatIsDue(stub);
    await runDurableObjectAlarm(stub);
    expect(sockets[0].sent.map((p) => p.op)).toEqual([1]);
    expect(sockets).toHaveLength(1);

    await beatIsDue(stub);
    await runDurableObjectAlarm(stub);
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([4900]);
    expect(sockets).toHaveLength(2);
    // The old socket's own close event must not drop the new socket or start another reconnect.
    await runInDurableObject(stub, () => sockets[0].emit('close', { code: 4900 }));
    expect((await stub.status()).connected).toBe(true);
    await hello(stub, sockets[1]);
    await beatIsDue(stub);
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].closeCalls).toEqual([]);
  });

  it('a socket that got Hello is not replaced for being old', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-old-healthy');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000008', '2000000000000000009');
    await hello(stub, sockets[0]);
    await runInDurableObject(stub, (instance) => {
      instance.openedAt = Date.now() - 2 * GATEWAY_CHECK_MS - 1;
    });
    await runDurableObjectAlarm(stub);
    expect(sockets[0].closeCalls).toEqual([]);
    expect(sockets).toHaveLength(1);
  });

  it('a socket that never gets Hello is replaced', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-no-hello');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000006', '2000000000000000007');
    await runInDurableObject(stub, (instance) => {
      instance.openedAt = Date.now() - 2 * GATEWAY_CHECK_MS - 1;
    });
    await runDurableObjectAlarm(stub);
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([4900]);
    // No session yet, so this is a fresh Identify and waits for the jittered alarm.
    expect(sockets).toHaveLength(1);
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe(GATEWAY_URL);
  });

  it('an invalid session waits before it identifies again', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-op9');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.random = () => 0.5;
    });
    await stub.register('1000000000000000007', '2000000000000000008');
    await hello(stub, sockets[0]);
    await ready(stub, sockets[0]);
    const before = Date.now();
    await receive(stub, sockets[0], { op: 9, d: false });
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([4900]);
    expect(sockets).toHaveLength(1);
    const alarmAt = await runInDurableObject(stub, (instance, state) => state.storage.getAlarm());
    expect(alarmAt - before).toBeGreaterThanOrEqual(3000);
    expect(alarmAt - before).toBeLessThan(3500);
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe(GATEWAY_URL);
  });

  it('a bad frame is logged by its error name and size, never by its content', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-bad-frame');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000061', '2000000000000000061');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A JSON error message quotes the start of its input.
    const frame = 'secret-1000000000000000099 wrote {"op":0';
    try {
      await runInDurableObject(stub, () => {
        sockets[0].emit('message', { data: frame });
        sockets[0].emit('message', { data: new Uint8Array(8).buffer });
      });
      expect(errors.mock.calls.map((args) => args.map(String).join(' '))).toEqual([
        `[gateway] ignoring a bad frame (SyntaxError, ${frame.length} characters)`,
        '[gateway] ignoring a bad frame (Error, 8 bytes)',
      ]);
    } finally {
      errors.mockRestore();
    }
  });

  it('repeated invalid sessions wait longer each time', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-op9-backoff');
    const sockets = await useFakeSockets(stub);
    // Jitter 0.5 keeps each Hello alarm 15 s out. Jitter 0 would make the first heartbeat, and so
    // the alarm, due at once; it is set only for the delay under test.
    const jitter = (value) =>
      runInDurableObject(stub, (instance) => {
        instance.random = () => value;
      });
    await jitter(0.5);
    await stub.register('1000000000000000009', '2000000000000000012');
    await hello(stub, sockets[0]);
    await receive(stub, sockets[0], { op: 9, d: false });
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
    await hello(stub, sockets[1]);
    await jitter(0);
    const before = Date.now();
    await receive(stub, sockets[1], { op: 9, d: false });
    const alarmAt = await runInDurableObject(stub, (instance, state) => state.storage.getAlarm());
    expect(Math.abs(alarmAt - before - 16_000)).toBeLessThan(1000);
    expect(sockets).toHaveLength(2);
  });
});

describe('gateway checks and limits', () => {
  const alarmOf = (stub) => runInDurableObject(stub, (instance, state) => state.storage.getAlarm());
  const checkIsDue = (stub) =>
    runInDurableObject(stub, (instance) => {
      instance.reconciledAt = 0;
    });

  it('channels without an open room are dropped by the periodic check', async () => {
    const guildId = '1000000000000000020';
    const openChannel = '2000000000000000020';
    const { code } = await openRoom(env.DB, { guildId, channelId: openChannel, hostUserId: 'host-1', now: Date.now() });
    await env.ROOM.getByName(roomName(guildId, openChannel))
      .open({ code, guildId, channelId: openChannel, hostUserId: 'host-1', game: 'universities', now: Date.now() });

    const stub = env.GATEWAY.getByName('gateway:test-reconcile');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.random = () => 0.5;
    });
    await stub.register(guildId, openChannel);
    await stub.register(guildId, '2000000000000000021');
    await hello(stub, sockets[0]);
    await ready(stub, sockets[0]);
    expect((await stub.status()).channels).toBe(2);
    await checkIsDue(stub);
    await runDurableObjectAlarm(stub);
    expect(await stub.status()).toMatchObject({ connected: true, channels: 1 });
    expect(await runInDurableObject(stub, (instance, state) => state.storage.kv.get('channels')))
      .toEqual([roomName(guildId, openChannel)]);
    expect(sockets[0].closeCalls).toEqual([]);
  });

  it('a room check that fails keeps the channel', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-reconcile-error');
    await useFakeSockets(stub);
    await stub.register('1000000000000000021', '2000000000000000022');
    await runInDurableObject(stub, (instance) => {
      const ROOM = {
        getByName: () => ({
          info: async () => {
            throw new Error('room is unreachable');
          },
        }),
      };
      instance.env = Object.create(instance.env, { ROOM: { value: ROOM } });
      instance.reconciledAt = 0;
    });
    await runDurableObjectAlarm(stub);
    expect((await stub.status()).channels).toBe(1);
    // The check still counts as done, so a failing room is not asked again on every alarm.
    expect(await runInDurableObject(stub, (instance) => instance.reconciledAt)).toBeGreaterThan(0);
  });

  it('the last dropped channel disconnects', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-reconcile-last');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000022', '2000000000000000023');
    await hello(stub, sockets[0]);
    await ready(stub, sockets[0]);
    await checkIsDue(stub);
    await runDurableObjectAlarm(stub);
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([1000]);
    expect(await alarmOf(stub)).toBeNull();
    expect(await stub.status()).toMatchObject({ connected: false, channels: 0 });
    expect(await runInDurableObject(stub, (instance, state) => state.storage.kv.get('session'))).toBeUndefined();
  });

  it('the daily identify cap stops identifying until the next UTC day', async () => {
    const guildId = '1000000000000000023';
    const channelId = '2000000000000000024';
    const cap = Math.floor(IDENTIFY_DAILY_BUDGET / Number(env.GATEWAY_SHARDS));
    const stub = env.GATEWAY.getByName('gateway:test-identify-cap');
    const sockets = await useFakeSockets(stub);
    await stub.register(guildId, channelId);
    // Used up after the socket opened (as for a reconnect, which the alarm opens without asking),
    // so the cap is found at Hello.
    await runInDurableObject(stub, (instance, state) => {
      state.storage.kv.put('identify', { day: utcDay(Date.now()), count: cap });
    });
    await hello(stub, sockets[0]);
    expect(sockets[0].sent.map((p) => p.op)).not.toContain(2);
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([1000]);
    expect(await alarmOf(stub)).toBe(nextUtcDayAt(Date.now()));
    expect(await stub.status()).toMatchObject({ connected: false, identifiesToday: cap });

    // Stopped: another room does not bring the socket back before the day is over.
    await stub.register(guildId, '2000000000000000025');
    expect(sockets).toHaveLength(1);

    // On the next UTC day the alarm connects again and identifies.
    await runInDurableObject(stub, (instance, state) => {
      state.storage.kv.put('identify', { day: '2000-01-01', count: cap });
    });
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
    await hello(stub, sockets[1]);
    expect(sockets[1].sent[0].op).toBe(2);
    expect(await stub.status()).toMatchObject({ connected: true, identifiesToday: 1 });
  });

  it('a register during a pending reconnect does not connect early', async () => {
    const guildId = '1000000000000000025';
    const stub = env.GATEWAY.getByName('gateway:test-register-backoff');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.random = () => 0.5;
    });
    await stub.register(guildId, '2000000000000000027');
    await hello(stub, sockets[0]);
    // A third invalid session in a row waits about a minute before identifying again.
    await runInDurableObject(stub, (instance) => {
      instance.session = { ...instance.session, invalidStreak: 2 };
    });
    await receive(stub, sockets[0], { op: 9, d: false });
    const pending = await alarmOf(stub);
    expect(pending - Date.now()).toBeGreaterThan(30_000);

    await stub.register(guildId, '2000000000000000028');
    expect(sockets).toHaveLength(1);
    expect(await alarmOf(stub)).toBe(pending);
    // An eviction does not lose the wait.
    await evictDurableObject(stub);
    const after = await useFakeSockets(stub);
    await stub.register(guildId, '2000000000000000029');
    expect(after).toHaveLength(0);
    expect(await alarmOf(stub)).toBe(pending);
    expect((await stub.status()).channels).toBe(3);

    await runDurableObjectAlarm(stub);
    expect(after).toHaveLength(1);
    expect(after[0].url).toBe(GATEWAY_URL);
  });

  it('a register after an eviction while capped opens no socket', async () => {
    const guildId = '1000000000000000026';
    const cap = Math.floor(IDENTIFY_DAILY_BUDGET / Number(env.GATEWAY_SHARDS));
    const stub = env.GATEWAY.getByName('gateway:test-identify-cap-evicted');
    await runInDurableObject(stub, (instance, state) => {
      state.storage.kv.put('identify', { day: utcDay(Date.now()), count: cap });
    });
    const capLines = vi.spyOn(console, 'error');
    try {
      await evictDurableObject(stub);
      const sockets = await useFakeSockets(stub);
      await stub.register(guildId, '2000000000000000030');
      expect(sockets).toHaveLength(0);
      expect(await alarmOf(stub)).toBe(nextUtcDayAt(Date.now()));
      expect(await stub.status()).toMatchObject({ connected: false, channels: 1, identifiesToday: cap });

      // Already waiting for the next day: later registers, even after another eviction, stay quiet.
      await evictDurableObject(stub);
      const again = await useFakeSockets(stub);
      await stub.register(guildId, '2000000000000000031');
      await stub.register(guildId, '2000000000000000032');
      expect(again).toHaveLength(0);
      expect(await alarmOf(stub)).toBe(nextUtcDayAt(Date.now()));
      const lines = capLines.mock.calls.filter(([text]) => String(text).startsWith('[gateway] daily identify cap reached'));
      expect(lines).toHaveLength(1);
    } finally {
      capLines.mockRestore();
    }
  });

  it('a register on a connected shard leaves its alarm alone', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-register-alarm');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000062', '2000000000000000062');
    const first = await alarmOf(stub);
    expect(first).toBeTypeOf('number');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await stub.register('1000000000000000062', '2000000000000000063');
    expect(await alarmOf(stub)).toBe(first);
    expect(sockets).toHaveLength(1);
  });

  /** Make the periodic check due, with a room check that first runs during(state). */
  const checkWith = (stub, during) =>
    runInDurableObject(stub, (instance, state) => {
      const ROOM = {
        getByName: () => ({
          info: async () => {
            during(state);
            return { open: true, ending: false };
          },
        }),
      };
      instance.env = Object.create(instance.env, { ROOM: { value: ROOM } });
      instance.reconciledAt = 0;
    });

  it('an invalid session during the periodic check keeps its wait', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-check-op9');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.random = () => 0.5;
    });
    await stub.register('1000000000000000063', '2000000000000000064');
    await hello(stub, sockets[0]);
    await ready(stub, sockets[0]);
    await checkWith(stub, () => sockets[0].receive({ op: 9, d: false }));
    const before = Date.now();
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(1);
    expect((await alarmOf(stub)) - before).toBeGreaterThan(2000);
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
  });

  it('the identify cap reached during the periodic check holds until the next UTC day', async () => {
    const cap = Math.floor(IDENTIFY_DAILY_BUDGET / Number(env.GATEWAY_SHARDS));
    const stub = env.GATEWAY.getByName('gateway:test-check-cap');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000064', '2000000000000000065');
    // The socket's Hello arrives while the check waits, and the day's share is used up by then.
    await checkWith(stub, (state) => {
      state.storage.kv.put('identify', { day: utcDay(Date.now()), count: cap });
      sockets[0].receive({ op: 10, d: { heartbeat_interval: 60_000 } });
    });
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(1);
    expect(await stub.status()).toMatchObject({ connected: false, stopped: 'identify-cap' });
    expect(await alarmOf(stub)).toBe(nextUtcDayAt(Date.now()));
  });

  it('a session with an empty ID identifies and is counted', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-empty-session');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.session = { ...instance.session, sessionId: '' };
    });
    await stub.register('1000000000000000065', '2000000000000000066');
    await hello(stub, sockets[0]);
    expect(sockets[0].sent[0].op).toBe(2);
    expect((await stub.status()).identifiesToday).toBe(1);
  });

  it('a socket without Hello and with an empty session ID identifies again', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-empty-session-no-hello');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.session = { ...instance.session, sessionId: '' };
    });
    await stub.register('1000000000000000066', '2000000000000000067');
    await runInDurableObject(stub, (instance) => {
      instance.openedAt = Date.now() - 2 * GATEWAY_CHECK_MS - 1;
    });
    await runDurableObjectAlarm(stub);
    expect(sockets[0].closeCalls.map(([code]) => code)).toEqual([4900]);
    // An empty ID is no session to resume: a fresh Identify waits for the jittered alarm.
    expect(sockets).toHaveLength(1);
    await runDurableObjectAlarm(stub);
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe(GATEWAY_URL);
  });

  it('the alarm does not store a session with an empty ID', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-empty-session-save');
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.session = { ...instance.session, sessionId: '' };
      instance.random = () => 0.5;
    });
    await stub.register('1000000000000000067', '2000000000000000068');
    await hello(stub, sockets[0]);
    await beatIsDue(stub);
    await runDurableObjectAlarm(stub);
    expect(sockets[0].sent.map((p) => p.op)).toEqual([2, 1]);
    expect(await runInDurableObject(stub, (instance, state) => state.storage.kv.get('session'))).toBeUndefined();
  });

  it('a resume is not counted against the identify cap', async () => {
    const stub = env.GATEWAY.getByName('gateway:test-identify-count');
    const sockets = await useFakeSockets(stub);
    await stub.register('1000000000000000024', '2000000000000000026');
    await hello(stub, sockets[0]);
    await ready(stub, sockets[0]);
    expect((await stub.status()).identifiesToday).toBe(1);
    await receive(stub, sockets[0], { op: 7 });
    expect(sockets).toHaveLength(2);
    await hello(stub, sockets[1]);
    expect(sockets[1].sent[0].op).toBe(6);
    expect((await stub.status()).identifiesToday).toBe(1);
  });
});

describe('room to gateway wiring', () => {
  /** A Room DO whose env has a token and a recording GATEWAY namespace. */
  async function wiredRoom(name, registerError = null) {
    const guildId = '1000000000000000010';
    const channelId = name;
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now: Date.now() });
    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    const calls = [];
    await runInDurableObject(stub, (instance) => {
      const GATEWAY = {
        getByName: (gatewayName) => ({
          register: async (g, c) => {
            calls.push([gatewayName, 'register', g, c]);
            if (registerError) throw registerError;
          },
          unregister: async (g, c) => calls.push([gatewayName, 'unregister', g, c]),
        }),
      };
      instance.env = Object.create(instance.env, { DISCORD_TOKEN: { value: 'test-token' }, GATEWAY: { value: GATEWAY } });
    });
    const open = () => stub.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now: Date.now() });
    return { stub, calls, guildId, channelId, open };
  }

  it('open registers the channel with its shard', async () => {
    const { stub, calls, guildId, channelId, open } = await wiredRoom('2000000000000000010');
    await open();
    expect(calls).toEqual([['gateway:0', 'register', guildId, channelId]]);
    expect((await stub.info()).open).toBe(true);
  });

  it('open fails and leaves nothing behind when the gateway refuses', async () => {
    const { stub, open } = await wiredRoom('2000000000000000011', new Error('gateway down'));
    const error = await open().then(() => null, (err) => err);
    expect(error?.message).toMatch(/gateway down/);
    expect((await stub.info()).open).toBe(false);
  });
});

describe('guild removal', () => {
  const scoreCount = (guildId) => env.DB.prepare('SELECT COUNT(*) AS n FROM scores WHERE guild_id = ?').bind(guildId).first('n');
  const seedScore = (guildId) =>
    applyScoreBatch(env.DB, {
      roomCode: `gateway-seed-${guildId}`,
      guildId,
      seq: 1,
      games: { universities: { u1: { name: 'alice', points: 1, correct: 1, attempts: 1, repeats: 0 } } },
      now: Date.now(),
    });

  /** A connected gateway that got Hello; with jitter 0.5 its Hello alarm stays 15 s out. */
  async function connectedGateway(name, guildId, channelId) {
    const stub = env.GATEWAY.getByName(name);
    const sockets = await useFakeSockets(stub);
    await runInDurableObject(stub, (instance) => {
      instance.random = () => 0.5;
    });
    await stub.register(guildId, channelId);
    await hello(stub, sockets[0]);
    return { stub, socket: sockets[0] };
  }

  it('a guild delete removes the guild', async () => {
    const removed = '1000000000000000040';
    const outage = '1000000000000000041';
    await seedScore(removed);
    await seedScore(outage);
    const { stub, socket } = await connectedGateway('gateway:test-guild-delete', '1000000000000000042', '2000000000000000040');
    await ready(stub, socket);
    const logs = vi.spyOn(console, 'log');
    try {
      // The outage goes first: a removal it started would be over by the time the second one is.
      await receive(stub, socket, { op: 0, t: 'GUILD_DELETE', s: 2, d: { id: outage, unavailable: true } });
      await receive(stub, socket, { op: 0, t: 'GUILD_DELETE', s: 3, d: { id: removed } });
      const line = await waitFor(() => logs.mock.calls.map(([text]) => String(text)).find((text) => text.includes('"event":"guild-delete"')));
      expect(JSON.parse(line)).toEqual({ gateway: 0, event: 'guild-delete', guild: removed, erased: 0, remaining: 0 });
      expect(logs.mock.calls.filter(([text]) => String(text).includes('"event":"guild-delete"'))).toHaveLength(1);
    } finally {
      logs.mockRestore();
    }
    expect(await scoreCount(removed)).toBe(0);
    expect(await scoreCount(outage)).toBe(1);
    // Guild events are not chat messages, so the message counts leave them out.
    expect(await stub.status()).toMatchObject({ received: 0, forwarded: 0, dropped: 0 });
  });

  // Last in this file: with one shard the cleanup removes every server of this file it is not told about.
  it('READY triggers the cleanup', async () => {
    const guildId = '1000000000000000043';
    const gone = '1000000000000000044';
    const big = '1000000000000000045';
    // Start from a D1 where no other server of this file waits to be removed: the counts in the
    // log line are then this test's own, however many servers the tests above leave behind.
    await cleanupGuilds(env, { shard: 0, shardCount: 1, presentIds: [guildId], registeredGuildIds: [], limit: Infinity });
    await seedScore(gone);
    // More ended rooms than one removal erases, so this server is left over for the next READY.
    const insert = env.DB.prepare('INSERT INTO rooms (code, guild_id, channel_id, host_user_id, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)');
    await env.DB.batch(
      Array.from({ length: ROOM_ERASE_BATCH + 1 }, (_, i) => insert.bind(`ready-${i}`, big, '2000000000000000042', 'host-1', i, i + 1)),
    );
    const { stub, socket } = await connectedGateway('gateway:test-ready-cleanup', guildId, '2000000000000000041');
    const logs = vi.spyOn(console, 'log');
    try {
      await receive(stub, socket, {
        op: 0,
        t: 'READY',
        s: 1,
        d: { session_id: 'sess-1', resume_gateway_url: 'wss://resume.example', guilds: [{ id: guildId, unavailable: true }] },
      });
      const line = await waitFor(
        () => logs.mock.calls.map(([text]) => String(text)).find((text) => text.includes('"event":"cleanup"')),
        10_000,
      );
      expect(JSON.parse(line)).toEqual({ gateway: 0, event: 'cleanup', removed: 1, remaining: 1, skipped: null });
    } finally {
      logs.mockRestore();
    }
    expect(await scoreCount(gone)).toBe(0);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM rooms WHERE guild_id = ?').bind(big).first('n')).toBe(1);
  }, 20_000);
});
