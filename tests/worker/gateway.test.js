import { env } from 'cloudflare:workers';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { GATEWAY_URL, INTENTS } from '../../worker/gatewaycore.js';
import { openRoom, roomName } from '../../worker/registry.js';
import { applySchema } from './helpers.js';

const WAIT_MS = 3000;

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

async function waitFor(check) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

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
    // The old socket's own close event must not start a second reconnect.
    await runInDurableObject(stub, () => sockets[0].emit('close', { code: 4900 }));
    expect(sockets).toHaveLength(2);
  });
});
