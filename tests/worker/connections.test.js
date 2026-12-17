import { env } from 'cloudflare:workers';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CONNECTION_EARLY_SYNC_MS, CONNECTION_SYNC_MS, CONNECTS_PER_IP_PER_MINUTE, MAX_CONNECTIONS_PER_IP, MAX_CONNECTIONS_TOTAL,
} from '../../worker/limits.js';
import { openRoom, roomName } from '../../worker/registry.js';
import { applySchema, waitFor } from './helpers.js';

const WAIT_MS = 10_000;

beforeAll(() => applySchema(env.DB));

/**
 * A counter of its own for one test, with the limits that test needs. A refusal does not bring the
 * sync forward unless the test asks for it: most rooms here are names only, so a sync would empty
 * the counts under test whenever the runtime gets to the alarm.
 */
async function counterWith(name, limits = {}) {
  const counter = env.CONNECTIONS.getByName(`test-${name}`);
  await runInDurableObject(counter, (instance) => {
    instance.limits = { ...instance.limits, earlySyncMs: Infinity, ...limits };
  });
  return counter;
}

const storedRooms = (counter) => runInDurableObject(counter, (instance, state) => state.storage.kv.get('rooms'));
const alarmOf = (counter) => runInDurableObject(counter, (instance, state) => state.storage.getAlarm());

/** Open a room and connect one viewer to it; the client key is the one the worker would send. */
async function roomWithViewer(name, key) {
  const guildId = `guild-${name}`;
  const channelId = `channel-${name}`;
  const now = Date.now();
  const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now });
  const stub = env.ROOM.getByName(roomName(guildId, channelId));
  await stub.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now });
  const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', 'X-Quiz-Client': key } });
  const ws = res.webSocket;
  ws.accept();
  return { stub, ws, name: roomName(guildId, channelId) };
}

describe('connection counter', () => {
  it('starts with the limits of limits.js', async () => {
    const counter = env.CONNECTIONS.getByName('test-defaults');
    expect(await runInDurableObject(counter, (instance) => instance.limits)).toEqual({
      total: MAX_CONNECTIONS_TOTAL,
      perIp: MAX_CONNECTIONS_PER_IP,
      perMinute: CONNECTS_PER_IP_PER_MINUTE,
      earlySyncMs: CONNECTION_EARLY_SYNC_MS,
    });
    expect(await counter.status()).toEqual({ total: 0, rooms: 0 });
    expect(await alarmOf(counter)).toBeNull();
  });

  it('admit counts per network and in total', async () => {
    const counter = await counterWith('admit', { total: 3, perIp: 2, perMinute: 30 });
    expect(await counter.admit('r1', 'a')).toBe('ok');
    expect(await counter.admit('r2', 'a')).toBe('ok'); // a network is counted over every room
    expect(await counter.admit('r1', 'a')).toBe('ip');
    expect(await counter.admit('r1', 'b')).toBe('ok');
    expect(await counter.admit('r1', 'c')).toBe('site');
    expect(await counter.status()).toEqual({ total: 3, rooms: 2 });

    await counter.release('r1', 'b');
    expect(await counter.admit('r1', 'c')).toBe('ok');
    await counter.release('r2', 'a');
    expect(await counter.admit('r2', 'a')).toBe('ok');
  });

  it('connections without a client key only count towards the total', async () => {
    const counter = await counterWith('no-key', { total: 3, perIp: 1, perMinute: 1 });
    for (let i = 0; i < 3; i += 1) expect(await counter.admit('r1', null)).toBe('ok');
    expect(await counter.admit('r1', null)).toBe('site');
    await counter.release('r1', null);
    expect(await counter.status()).toEqual({ total: 2, rooms: 1 });
  });

  it('connections per minute are limited per network', async () => {
    const counter = await counterWith('per-minute', { perMinute: 3 });
    for (let i = 0; i < 3; i += 1) {
      expect(await counter.admit('r1', 'a')).toBe('ok');
      await counter.release('r1', 'a');
    }
    expect(await counter.admit('r1', 'a')).toBe('ip');
    expect(await counter.status()).toEqual({ total: 0, rooms: 0 });
    expect(await counter.admit('r1', 'b')).toBe('ok');
  });

  it('only connections that pass the other limits use up the minute', async () => {
    const counter = await counterWith('refused', { perIp: 1, perMinute: 2 });
    expect(await counter.admit('r1', 'a')).toBe('ok');
    for (let i = 0; i < 5; i += 1) expect(await counter.admit('r1', 'a')).toBe('ip');
    await counter.release('r1', 'a');
    expect(await counter.admit('r1', 'a')).toBe('ok');
  });

  it('a count never goes below zero', async () => {
    const counter = await counterWith('floor');
    await counter.release('r1', 'a');
    expect(await counter.admit('r1', 'a')).toBe('ok');
    await counter.release('r1', 'b');
    await counter.release('r1', 'a');
    await counter.release('r1', 'a');
    expect(await counter.status()).toEqual({ total: 0, rooms: 0 });
  });

  it('a dropped room gives back its counts and is no longer stored', async () => {
    const counter = await counterWith('drop', { perIp: 2 });
    await counter.admit('r1', 'a');
    await counter.admit('r1', 'a');
    await counter.admit('r2', 'b');
    await counter.dropRoom('r1');
    expect(await counter.status()).toEqual({ total: 1, rooms: 1 });
    expect(await counter.admit('r2', 'a')).toBe('ok');
    expect(await storedRooms(counter)).toEqual(['r2']);
    await counter.dropRoom('never-seen');
    expect(await counter.status()).toEqual({ total: 2, rooms: 1 });
  });

  it('the first connection starts the sync clock and only room names are stored', async () => {
    const counter = await counterWith('clock');
    const before = Date.now();
    await counter.admit('r1', 'a');
    const alarm = await alarmOf(counter);
    expect(alarm).toBeGreaterThanOrEqual(before + CONNECTION_SYNC_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + CONNECTION_SYNC_MS);
    await counter.admit('r2', 'a');
    expect(await alarmOf(counter)).toBe(alarm); // a later connection does not push the sync back
    const stored = await runInDurableObject(counter, (instance, state) => Object.fromEntries(state.storage.kv.list()));
    expect(stored).toEqual({ rooms: ['r1', 'r2'] });
  });

  it('stale counts are corrected from the rooms', async () => {
    const counter = await counterWith('stale', { perIp: 2 });
    const name = roomName('guild-stale', 'channel-stale');
    expect(await counter.admit(name, 'a')).toBe('ok');
    expect(await counter.admit(name, 'a')).toBe('ok');
    expect(await counter.admit(name, 'a')).toBe('ip');
    // The room was restarted: its sockets are gone and nobody released them.
    expect(await runDurableObjectAlarm(counter)).toBe(true);
    expect(await counter.status()).toEqual({ total: 0, rooms: 0 });
    expect(await counter.admit(name, 'a')).toBe('ok');
  });

  it('a room without connections leaves the list one sync after its last new connection', async () => {
    const counter = await counterWith('leave');
    const name = roomName('guild-leave', 'channel-leave');
    await counter.admit(name, 'a');
    // The connection may have been admitted but not accepted yet, so the room stays listed once more.
    expect(await runDurableObjectAlarm(counter)).toBe(true);
    expect(await storedRooms(counter)).toEqual([name]);
    expect(await alarmOf(counter)).toBeGreaterThan(Date.now());
    expect(await runDurableObjectAlarm(counter)).toBe(true);
    expect(await storedRooms(counter)).toEqual([]);
    expect(await alarmOf(counter)).toBeNull();
  });

  it('a restarted counter rebuilds from the rooms', async () => {
    // The counter the rooms themselves use.
    const counter = env.CONNECTIONS.getByName('connections');
    const { stub, name } = await roomWithViewer('rebuild', 'a');
    expect(await counter.status()).toEqual({ total: 1, rooms: 1 });
    await evictDurableObject(counter);
    // The first call starts the counter again, and its alarm is due at once: no need to run it here.
    await waitFor(async () => (await counter.status()).total === 1, WAIT_MS);
    expect(await runInDurableObject(counter, (instance) => [...instance.counts.get(name)])).toEqual([['a', 1]]);
    expect(await alarmOf(counter)).toBeGreaterThan(Date.now());
    await stub.end('host');
    expect(await counter.status()).toEqual({ total: 0, rooms: 0 });
  });

  it('a room that cannot answer keeps its counts and is asked again', async () => {
    const counter = await counterWith('room-down');
    await counter.admit('down', 'a');
    await counter.admit('up', 'b');
    await runInDurableObject(counter, (instance) => {
      const ROOM = {
        getByName: (name) => ({
          connectionCounts: async () => {
            if (name === 'down') throw new Error('room is down');
            return { b: 2, '': 1 };
          },
        }),
      };
      instance.env = Object.create(instance.env, { ROOM: { value: ROOM } });
    });
    for (let i = 0; i < 2; i += 1) {
      expect(await runDurableObjectAlarm(counter)).toBe(true);
      expect(await counter.status()).toEqual({ total: 4, rooms: 2 });
      expect(await storedRooms(counter)).toEqual(['down', 'up']);
    }
  });

  it('a refusal on the open count brings the sync forward, at most once in a while', async () => {
    const counter = await counterWith('early-sync', { total: 3, perIp: 2, earlySyncMs: CONNECTION_EARLY_SYNC_MS });
    // A room that restarted: it has no sockets, but its old counts are still here.
    const name = roomName('guild-early-sync', 'channel-early-sync');
    expect(await counter.admit(name, 'a')).toBe('ok');
    expect(await counter.admit(name, 'a')).toBe('ok');
    expect(await counter.admit(name, 'a')).toBe('ip');
    // The runtime runs the alarm by itself once it is due, here at once, and the room has nobody.
    await waitFor(async () => (await counter.status()).total === 0);
    expect(await counter.admit(name, 'a')).toBe('ok');

    // Refused again within CONNECTION_EARLY_SYNC_MS, on the network or the site count: no sync now.
    expect(await counter.admit(name, 'a')).toBe('ok');
    expect(await counter.admit(name, 'a')).toBe('ip');
    expect(await counter.admit(name, 'b')).toBe('ok');
    expect(await counter.admit(name, 'c')).toBe('site');
    expect(await alarmOf(counter)).toBeGreaterThan(Date.now() + CONNECTION_SYNC_MS - CONNECTION_EARLY_SYNC_MS);
    expect(await counter.status()).toEqual({ total: 3, rooms: 1 });
  });

  it('a refusal for connecting too often does not sync early', async () => {
    const counter = await counterWith('no-early-sync', { perMinute: 1, earlySyncMs: CONNECTION_EARLY_SYNC_MS });
    expect(await counter.admit('r1', 'a')).toBe('ok');
    const scheduled = await alarmOf(counter);
    await counter.release('r1', 'a');
    expect(await counter.admit('r1', 'a')).toBe('ip');
    expect(await alarmOf(counter)).toBe(scheduled);
  });

  it('a sync does not start the per-minute windows over', async () => {
    const counter = await counterWith('minute-kept', { perMinute: 2 });
    for (let i = 0; i < 2; i += 1) {
      expect(await counter.admit('r1', 'a')).toBe('ok');
      await counter.release('r1', 'a');
    }
    expect(await counter.admit('r1', 'a')).toBe('ip');
    expect(await runDurableObjectAlarm(counter)).toBe(true);
    expect(await counter.admit('r1', 'a')).toBe('ip');
    expect(await counter.admit('r1', 'b')).toBe('ok');
  });

  it('a counter woken by its alarm after an eviction syncs once and waits a full period', async () => {
    const counter = await counterWith('evicted-alarm');
    // A room with a viewer, so the sync keeps it listed and sets the next alarm.
    const { stub: room, ws, name } = await roomWithViewer('evicted-alarm', 'a');
    expect(await counter.admit(name, 'a')).toBe('ok');
    // Count the rooms' answers: RPC finds the method on the class, which every Room DO shares.
    let asked = 0;
    const original = await runInDurableObject(room, (instance) => {
      const proto = Object.getPrototypeOf(instance);
      const real = proto.connectionCounts;
      proto.connectionCounts = function connectionCounts() {
        asked += 1;
        return real.call(this);
      };
      return real;
    });
    try {
      await evictDurableObject(counter);
      const before = Date.now();
      expect(await runDurableObjectAlarm(counter)).toBe(true);
      expect(asked).toBe(1);
      const next = await alarmOf(counter);
      expect(next).toBeGreaterThanOrEqual(before + CONNECTION_SYNC_MS);
      expect(next).toBeLessThanOrEqual(Date.now() + CONNECTION_SYNC_MS);
      expect(asked).toBe(1);
    } finally {
      await runInDurableObject(room, (instance) => {
        Object.getPrototypeOf(instance).connectionCounts = original;
      });
      ws.close(1000, 'bye');
      await room.end('host');
    }
  });
});
