import { env } from 'cloudflare:workers';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { devRecorder } from '../../worker/discord.js';
import { ALARM_RETRY_BASE_MS, ALARM_RETRY_MAX_MS, IDLE_MS, RECONCILE_MS } from '../../worker/limits.js';
import { openRoom, roomName } from '../../worker/registry.js';
import { saveRoom } from '../../worker/roomstore.js';
import { takeBatch } from '../../worker/scorebuffer.js';
import { topScores } from '../../worker/scores.js';
import { applySchema, waitFor } from './helpers.js';

// Retries of a room's end, its check and its score writes. A file of its own: room.test.js has
// nearly MAX_ROOMS_TOTAL rooms open in its D1.

beforeAll(() => applySchema(env.DB));
beforeEach(() => devRecorder.clear());

// No test here may reach Discord: a room given a token would send its REST calls through fetch.
let fetchSpy;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('no network in tests');
  });
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

// A room that talks to the Gateway needs snowflake IDs (shardOf reads them as numbers).
async function openTestRoom(name, { guildId = `guild-${name}`, channelId = `channel-${name}` } = {}) {
  const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now: Date.now() });
  const stub = env.ROOM.getByName(roomName(guildId, channelId));
  await stub.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now: Date.now() });
  const chat = (messageId, content) =>
    stub.chatMessage({ messageId, guildId, channelId, authorId: 'u1', name: 'alice', content });
  return { stub, code, guildId, channelId, chat };
}

const alarmOf = (stub) => runInDurableObject(stub, (instance, state) => state.storage.getAlarm());
const endedAt = (code) => env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first('ended_at');
const universityTop = (guildId) => topScores(env.DB, guildId, 'universities', 10);
const aliceRow = { userId: 'u1', name: 'alice', points: 1, correct: 1, attempts: 1, repeats: 0 };

/**
 * Give the room an env whose D1 fails to close rooms while closing.left > 0. With gateway, it
 * also gets a token and a Gateway namespace that records calls (as in gateway.test.js); only
 * after the end was announced, so the summary posts go to the dev recorder.
 */
function wire(stub, { closing, gateway = null }) {
  return runInDurableObject(stub, (instance) => {
    const db = {
      prepare(sql) {
        if (closing.left === 0 || !sql.startsWith('UPDATE rooms SET ended_at')) return env.DB.prepare(sql);
        closing.left -= 1;
        return {
          bind: () => ({
            run: async () => {
              throw new Error('D1 is down');
            },
          }),
        };
      },
      batch: (statements) => env.DB.batch(statements),
    };
    const props = { DB: { value: db } };
    if (gateway !== null) {
      props.DISCORD_TOKEN = { value: 'test-token' };
      props.GATEWAY = {
        value: {
          getByName: (name) => ({
            register: async (g, c) => gateway.push([name, 'register', g, c]),
            unregister: async (g, c) => gateway.push([name, 'unregister', g, c]),
          }),
        },
      };
    }
    instance.env = Object.create(env, props);
  });
}

function makeIdle(stub) {
  return runInDurableObject(stub, (instance, state) => {
    instance.meta.lastActivityAt = Date.now() - IDLE_MS - 1000;
    saveRoom(state.storage.kv, { meta: instance.meta });
  });
}

/** Run the alarm now; returns the range the wait until the next alarm lies in, or null for none. */
async function runAlarm(stub) {
  const before = Date.now();
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  const after = Date.now();
  const alarm = await alarmOf(stub);
  return alarm === null ? null : [alarm - after, alarm - before];
}

describe('a room whose end fails', () => {
  it('tries again later and later from its own alarm and ends once D1 is back', async () => {
    const { stub, code, guildId, channelId, chat } = await openTestRoom('end-backoff', {
      guildId: '1000000000000000040', channelId: '2000000000000000040',
    });
    await chat('m1', '臺大');
    // More failures than the runtime's six retries of a throwing alarm.
    const closing = { left: 8 };
    await wire(stub, { closing });
    await makeIdle(stub);
    const gateway = [];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const waits = [];
      waits.push(await runAlarm(stub));
      expect(await stub.info()).toMatchObject({ open: false, ending: true });
      await wire(stub, { closing, gateway });
      for (let run = 2; run <= 8; run += 1) {
        if (run === 5) {
          // The failure count is stored, so a fresh instance keeps waiting longer.
          await evictDurableObject(stub);
          await wire(stub, { closing, gateway });
        }
        waits.push(await runAlarm(stub));
      }
      const expected = [1, 2, 4, 8, 16, 30, 30, 30].map((minutes) => minutes * 60_000);
      expect(expected.at(-1)).toBe(ALARM_RETRY_MAX_MS);
      expect(expected[0]).toBe(ALARM_RETRY_BASE_MS);
      for (const [i, range] of waits.entries()) {
        expect(range, `wait ${i + 1}`).not.toBeNull();
        expect(range[0]).toBeLessThanOrEqual(expected[i]);
        expect(range[1]).toBeGreaterThanOrEqual(expected[i]);
      }
      expect(gateway).toEqual([]);
      expect(await endedAt(code)).toBeNull();
      const logged = errors.mock.calls.map((args) => args.join(' ')).filter((line) => line.startsWith('[room] ending'));
      expect(logged).toHaveLength(8);
      expect(logged[0]).toBe('[room] ending the room failed; it is tried again later D1 is down');

      // D1 is back: the next alarm finishes the end, and nothing else is scheduled.
      expect(await runAlarm(stub)).toBeNull();
    } finally {
      errors.mockRestore();
    }
    expect(gateway).toEqual([['gateway:0', 'unregister', guildId, channelId]]);
    expect(await endedAt(code)).toBeTypeOf('number');
    expect(await stub.info()).toMatchObject({ open: false, ending: false });
    expect(await universityTop(guildId)).toEqual([aliceRow]);
    const meta = await runInDurableObject(stub, (instance, state) => state.storage.kv.get('meta'));
    expect(meta).not.toHaveProperty('endFailures');
    // Everyone was told once.
    const posts = devRecorder.calls.filter((call) => call.method === 'postMessage' && call.args[0] === channelId);
    expect(posts).toHaveLength(1);
  });

  it('called from a command, leaves its next try scheduled', async () => {
    const { stub, code } = await openTestRoom('end-rpc');
    await wire(stub, { closing: { left: 1 } });
    const before = Date.now();
    const failure = await stub.end('command').then(() => null, (err) => err);
    expect(failure?.message).toMatch(/D1 is down/);
    const alarm = await alarmOf(stub);
    expect(alarm).toBeGreaterThanOrEqual(before + ALARM_RETRY_BASE_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + ALARM_RETRY_BASE_MS);
    expect(await runAlarm(stub)).toBeNull();
    expect(await endedAt(code)).toBeTypeOf('number');
  });

  it('keeps only its summary and scores, without the host, and takes no host commands', async () => {
    const { stub, chat } = await openTestRoom('end-parts');
    await chat('m1', '臺大');
    await wire(stub, { closing: { left: 1 } });
    const failure = await stub.end('command').then(() => null, (err) => err);
    expect(failure?.message).toMatch(/D1 is down/);
    const parts = ['meta', 'room', 'tally', 'recent', 'announced', 'reactions', 'scores', 'summary'];
    const stored = await runInDurableObject(stub, (instance, state) => ({
      kept: parts.filter((key) => state.storage.kv.get(key) !== undefined),
      meta: state.storage.kv.get('meta'),
      memory: instance.meta,
    }));
    expect(stored.kept).toEqual(['meta', 'scores', 'summary']);
    for (const meta of [stored.meta, stored.memory]) {
      expect(meta).not.toHaveProperty('hostUserId');
      expect(meta).not.toHaveProperty('hostHash');
      expect(meta.endingAt).toBeTypeOf('number');
    }
    const commands = [() => stub.hostCommand({ action: 'switch', game: 'livehouses' }), () => stub.rotateHostSecret()];
    for (const command of commands) {
      const error = await command().then(() => null, (err) => err);
      expect(error?.message).toMatch(/not open/);
    }
    expect(await runAlarm(stub)).toBeNull();
    expect((await stub.info()).ending).toBe(false);
  });

  it('throws to the runtime from its alarm when it cannot set its next try', async () => {
    const { stub, code } = await openTestRoom('end-retry-unset');
    const closing = { left: 2 };
    await wire(stub, { closing });
    await makeIdle(stub);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runAlarm(stub)).not.toBeNull();
      await runInDurableObject(stub, (instance) => {
        instance.ctx.storage.setAlarm = async () => {
          throw new Error('storage is down');
        };
      });
      // No next try is set, so only the runtime's own retry of this alarm can bring the end back.
      const failure = await runDurableObjectAlarm(stub).then(() => null, (err) => err);
      expect(failure?.message).toMatch(/D1 is down.*storage is down/);
    } finally {
      await runInDurableObject(stub, (instance) => {
        delete instance.ctx.storage.setAlarm;
      });
      errors.mockRestore();
    }
    // The runtime's retry, once D1 is back, finishes the end.
    await runInDurableObject(stub, (instance) => instance.alarm());
    expect(await endedAt(code)).toBeTypeOf('number');
    expect(await stub.info()).toMatchObject({ open: false, ending: false });
  });

  it('called twice at once fails once for both and is told once when it ends', async () => {
    const { stub, code, channelId, chat } = await openTestRoom('end-twice');
    await chat('m1', '臺大');
    const closing = { down: true };
    // The first end's close in D1 waits at a gate and then fails; the second end is called while
    // it waits. Both calls are made inside the room, so the second one surely comes before the
    // gate opens (a fetch from the test may reach the room before an RPC sent earlier).
    const failures = await runInDurableObject(stub, async (instance) => {
      let atGate;
      const reached = new Promise((resolve) => {
        atGate = resolve;
      });
      let openGate;
      const gate = new Promise((resolve) => {
        openGate = resolve;
      });
      const realEnv = instance.env;
      const db = {
        prepare(sql) {
          if (!closing.down || !sql.startsWith('UPDATE rooms SET ended_at')) return realEnv.DB.prepare(sql);
          return {
            bind: () => ({
              run: async () => {
                atGate();
                await gate;
                throw new Error('D1 is down');
              },
            }),
          };
        },
        batch: (statements) => realEnv.DB.batch(statements),
      };
      instance.env = Object.create(realEnv, { DB: { value: db } });
      const first = instance.end('command').then(() => null, (err) => err.message);
      await reached;
      const second = instance.end('command').then(() => null, (err) => err.message);
      openGate();
      return Promise.all([first, second]);
    });
    expect(failures).toEqual(['D1 is down', 'D1 is down']);
    const meta = await runInDurableObject(stub, (instance, state) => state.storage.kv.get('meta'));
    expect(meta.endFailures).toBe(1);

    closing.down = false;
    expect(await runAlarm(stub)).toBeNull();
    expect(await endedAt(code)).toBeTypeOf('number');
    const posts = devRecorder.calls.filter((call) => call.method === 'postMessage' && call.args[0] === channelId);
    expect(posts).toHaveLength(1);
    expect(posts[0].args[1]).toMatch(/^Room ended\. Results:/);
  });
});

describe('a room check', () => {
  it('that hears back from D1 after the room ended does not register the channel again', async () => {
    const { stub, guildId, channelId } = await openTestRoom('check-ended', {
      guildId: '1000000000000000041', channelId: '2000000000000000041',
    });
    const gateway = [];
    let openGate;
    let atGate = false;
    await wire(stub, { closing: { left: 0 }, gateway });
    // The check's D1 read sees the room open, then waits at a gate before it answers. The gate is
    // made and opened inside the room: a promise of the test's own would carry its I/O context.
    await runInDurableObject(stub, (instance, state) => {
      const gate = new Promise((resolve) => {
        openGate = resolve;
      });
      const wired = instance.env;
      const db = {
        prepare(sql) {
          const statement = wired.DB.prepare(sql);
          if (!sql.startsWith('SELECT') || !sql.includes('WHERE code = ? AND ended_at IS NULL')) return statement;
          return {
            bind: (...args) => ({
              first: async () => {
                const row = await statement.bind(...args).first();
                atGate = true;
                await gate;
                return row;
              },
            }),
          };
        },
        batch: (statements) => wired.DB.batch(statements),
      };
      instance.env = Object.create(wired, { DB: { value: db } });
      instance.meta.checkedAt = Date.now() - RECONCILE_MS - 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    // Summary posts would need the token; the room has it now, so they go through fetch (mocked).
    fetchSpy.mockImplementation(async () => new Response('{}', { status: 200 }));
    const checking = runDurableObjectAlarm(stub);
    await waitFor(() => atGate);
    await stub.end('host');
    await runInDurableObject(stub, () => openGate());
    expect(await checking).toBe(true);
    expect(gateway).toEqual([['gateway:0', 'unregister', guildId, channelId]]);
    expect(fetchSpy.mock.calls.every(([url]) => String(url).startsWith('https://discord.com/api/'))).toBe(true);
    fetchSpy.mockClear();
  });
});

describe('room score writes', () => {
  it('a write cut off by a restart goes out at the next alarm', async () => {
    const { stub, guildId, chat } = await openTestRoom('score-cut-off');
    await chat('m1', '臺大');
    // The batch was taken and stored, then the object restarted before D1 answered.
    await runInDurableObject(stub, (instance, state) => {
      takeBatch(instance.scores);
      saveRoom(state.storage.kv, { scores: instance.scores });
    });
    await evictDurableObject(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });

  it('switching games while a failed write waits for its retry does not wait for D1 again', async () => {
    const { stub, chat } = await openTestRoom('score-switch-wait');
    await chat('m1', '臺大');
    let batches = 0;
    await runInDurableObject(stub, (instance) => {
      const db = {
        prepare: (sql) => env.DB.prepare(sql),
        batch: async () => {
          batches += 1;
          throw new Error('D1 batch is down');
        },
      };
      instance.env = Object.create(env, { DB: { value: db } });
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await stub.hostCommand({ action: 'switch', game: 'livehouses' });
      expect(batches).toBe(1);
      await stub.hostCommand({ action: 'switch', game: 'universities' });
      await stub.hostCommand({ action: 'switch', game: 'festivals' });
      expect(batches).toBe(1);
    } finally {
      errors.mockRestore();
    }
  });
});
