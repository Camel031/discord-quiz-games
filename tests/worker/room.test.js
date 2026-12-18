import { env } from 'cloudflare:workers';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { devRecorder } from '../../worker/discord.js';
import { GAME_KEYS, gameByKey } from '../../worker/games.js';
import { setLeaderboard } from '../../worker/guilds.js';
import {
  CLIENT_MESSAGE_LIMIT, HELLO_TIMEOUT_MS, HOST_COMMANDS_PER_SECOND, HOST_MESSAGE_LIMIT, LIFETIME_MS, LOBBY_HEARTBEAT_MS,
  LOBBY_REFRESH_MS, MAX_VIEWERS_PER_ROOM, PLAYER_MESSAGE_WINDOW_MS, REACTION_BLOCK_MS, REACTION_BURST, RECONCILE_MS,
} from '../../worker/limits.js';
import { setProfile } from '../../worker/profiles.js';
import { closeRoom, openRoom, roomName } from '../../worker/registry.js';
import { loadRoom, saveRoom } from '../../worker/roomstore.js';
import { takeBatch } from '../../worker/scorebuffer.js';
import { applyScoreBatch, topScores } from '../../worker/scores.js';
import { FINAL_STANDINGS } from '../../worker/texts.js';
import { applySchema, waitFor } from './helpers.js';

const WAIT_MS = 3000;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

beforeAll(() => applySchema(env.DB));
beforeEach(() => devRecorder.clear());

/**
 * Register a room in D1 and open its Durable Object; every test passes its own name. extra goes
 * to open as well (lobby, guildName).
 */
async function openTestRoom(name, game = 'universities', extra = {}) {
  const guildId = `guild-${name}`;
  const channelId = `channel-${name}`;
  const hostUserId = 'host-1';
  const now = Date.now();
  const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId, now });
  const stub = env.ROOM.getByName(roomName(guildId, channelId));
  const openArgs = { code, guildId, channelId, hostUserId, game, now, ...extra };
  const { hostSecret } = await stub.open(openArgs);
  const chat = (messageId, content, authorId = 'u1', name = 'alice') =>
    stub.chatMessage({ messageId, guildId, channelId, authorId, name, content });
  return { stub, code, guildId, channelId, hostSecret, openArgs, chat };
}

/** A browser-side socket that keeps every message it receives and its close event. */
async function connect(stub, headers = {}) {
  const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', ...headers } });
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  expect(ws).toBeTruthy();
  const client = { ws, messages: [], closed: null, waiters: new Set() };
  const notify = () => {
    for (const waiter of [...client.waiters]) waiter();
  };
  ws.addEventListener('message', (event) => {
    client.messages.push(JSON.parse(event.data));
    notify();
  });
  ws.addEventListener('close', (event) => {
    client.closed = { code: event.code, reason: event.reason };
    notify();
  });
  ws.accept();
  return client;
}

function until(client, check, label) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const attempt = () => {
      const value = check();
      if (!value) return;
      clearTimeout(timer);
      client.waiters.delete(attempt);
      resolve(value);
    };
    timer = setTimeout(() => {
      client.waiters.delete(attempt);
      reject(new Error(`timed out waiting for ${label}`));
    }, WAIT_MS);
    client.waiters.add(attempt);
    attempt();
  });
}

const send = (client, value) => client.ws.send(JSON.stringify(value));
const nextMessage = (client, predicate, from = 0) =>
  until(client, () => client.messages.slice(from).find(predicate), 'a message');
const closed = (client) => until(client, () => client.closed, 'the socket to close');

async function hello(client, role, token) {
  const from = client.messages.length;
  send(client, token === undefined ? { type: 'hello', role } : { type: 'hello', role, token });
  return nextMessage(client, (m) => m.type === 'snapshot', from);
}

const discordCalls = (method, channelId) =>
  devRecorder.calls.filter((call) => call.method === method && call.args[0] === channelId);

const universityTop = (guildId) => topScores(env.DB, guildId, 'universities', 10);
const aliceRow = { userId: 'u1', name: 'alice', points: 1, correct: 1, attempts: 1, repeats: 0 };

/** Make the room's pending scores due and run its alarm, as the flush timer would. */
async function flushNow(stub) {
  await runInDurableObject(stub, (instance, state) => {
    instance.scores.dueAt = Date.now() - 1000;
    saveRoom(state.storage.kv, { scores: instance.scores });
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}

/**
 * Put the room's next score write an hour ahead, before the answers of a test that must not race
 * the real SCORE_FLUSH_MS alarm: the first answer keeps this due time instead of setting one.
 */
async function holdFlush(stub) {
  await runInDurableObject(stub, (instance, state) => {
    instance.scores.dueAt = Date.now() + 60 * 60 * 1000;
    saveRoom(state.storage.kv, { scores: instance.scores });
  });
}

/** A copy of env whose D1 batch throws; prepare still reaches the real D1. */
function withFailingBatch(realEnv) {
  const db = {
    prepare: (sql) => realEnv.DB.prepare(sql),
    batch: async () => {
      throw new Error('D1 batch is down');
    },
  };
  return new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
}

/** Swap the room's env for one whose D1 batch fails; returns the real env to put back. */
async function failScoreWrites(stub) {
  let realEnv = null;
  await runInDurableObject(stub, (instance) => {
    realEnv = instance.env;
    instance.env = withFailingBatch(realEnv);
  });
  return realEnv;
}

describe('room durable object', () => {
  it('open returns a host secret once', async () => {
    const { stub, hostSecret, openArgs } = await openTestRoom('open-once');
    expect(hostSecret).toMatch(SECRET);
    // Not expect(...).rejects: probing the RPC promise's properties leaves pipelined calls that reject unhandled.
    const error = await stub.open(openArgs).then(() => null, (err) => err);
    expect(error?.message).toMatch(/already open/);
  });

  it('viewers get a snapshot of every game', async () => {
    const { stub, code } = await openTestRoom('viewer-snapshot');
    const viewer = await connect(stub);
    const snapshot = await hello(viewer, 'viewer');
    expect(Object.keys(snapshot.games).sort()).toEqual(['festivals', 'livehouses', 'universities']);
    expect(snapshot.room).toMatchObject({ code, current: 'universities', games: GAME_KEYS, ended: false });
    expect(snapshot.games.universities.seq).toBe(snapshot.seq);
  });

  it('host commands reach the viewers', async () => {
    const { stub, hostSecret } = await openTestRoom('host-commands');
    const host = await connect(stub);
    await hello(host, 'host', hostSecret);
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    send(host, { type: 'cmd', id: 'c1', action: 'guess', text: '臺大' });
    const result = await nextMessage(host, (m) => m.type === 'result' && m.id === 'c1');
    expect(result.result).toMatchObject({ status: 'correct', gained: 1, found: 1 });
    const found = await nextMessage(viewer, (m) => m.type === 'event' && m.kind === 'found');
    expect(found.entry.who).toBe('主持人');
    expect((await stub.info()).found.universities).toBe(1);
  });

  it('a host may send five commands a second', async () => {
    const { stub, hostSecret } = await openTestRoom('host-rate');
    const host = await connect(stub);
    await hello(host, 'host', hostSecret);
    for (let i = 0; i <= HOST_COMMANDS_PER_SECOND; i += 1) send(host, { type: 'cmd', id: `c${i}`, action: 'start' });
    const last = `c${HOST_COMMANDS_PER_SECOND}`;
    expect(await nextMessage(host, (m) => m.id === last)).toEqual({ type: 'error', id: last, message: 'too many commands' });
    expect(host.messages.filter((m) => m.type === 'result')).toHaveLength(HOST_COMMANDS_PER_SECOND);
  });

  it('viewer commands close the connection', async () => {
    const { stub } = await openTestRoom('viewer-cmd');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    send(viewer, { type: 'cmd', id: 'c1', action: 'reveal' });
    expect((await closed(viewer)).code).toBe(1008);
    const other = await connect(stub);
    expect((await hello(other, 'viewer')).games.universities.revealed).toBe(false);
  });

  it('a connection says hello first and speaks the protocol', async () => {
    const { stub } = await openTestRoom('protocol');
    const early = await connect(stub);
    send(early, { type: 'resync' });
    expect((await closed(early)).code).toBe(1008);
    const junk = await connect(stub);
    await hello(junk, 'viewer');
    junk.ws.send('not json');
    expect((await closed(junk)).code).toBe(1008);
  });

  it('pings get pongs and resyncs are throttled', async () => {
    const { stub } = await openTestRoom('resync');
    const viewer = await connect(stub);
    viewer.ws.send('{"type":"ping"}');
    await nextMessage(viewer, (m) => m.type === 'pong');
    await hello(viewer, 'viewer');
    send(viewer, { type: 'resync' });
    send(viewer, { type: 'resync' });
    viewer.ws.send('{ "type": "ping" }'); // not the auto-response text, so the room answers it in order
    const from = viewer.messages.findIndex((m) => m.type === 'pong') + 1;
    await nextMessage(viewer, (m) => m.type === 'pong', from);
    expect(viewer.messages.filter((m) => m.type === 'snapshot')).toHaveLength(2);
  });

  it('a viewer who leaves gets the close answered and is no longer counted', async () => {
    const { stub } = await openTestRoom('leave');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    expect((await stub.info()).viewers).toBe(1);
    viewer.ws.close(1000, 'bye');
    expect((await closed(viewer)).code).toBe(1000);
    expect((await stub.info()).viewers).toBe(0);
  });

  it('a wrong host token closes the connection', async () => {
    const { stub } = await openTestRoom('wrong-token');
    const host = await connect(stub);
    send(host, { type: 'hello', role: 'host', token: 'x'.repeat(43) });
    expect(await nextMessage(host, (m) => m.type === 'error')).toEqual({ type: 'error', message: 'bad host token' });
    expect((await closed(host)).code).toBe(4003);
  });

  it('chat answers score and react once', async () => {
    const { stub, channelId, chat } = await openTestRoom('chat-once');
    expect(await chat('m1', '臺大')).toEqual({ statuses: ['correct'], ignored: null });
    const reactions = () => discordCalls('addReaction', channelId).filter((call) => call.args[1] === 'm1');
    expect(reactions()).toEqual([{ method: 'addReaction', args: [channelId, 'm1', '✅'] }]);
    expect(await chat('m1', '臺大')).toEqual({ statuses: [], ignored: 'duplicate' });
    expect(reactions()).toHaveLength(1);
    expect((await stub.info()).found.universities).toBe(1);
  });

  it('reactions over the burst are sent by the alarm', async () => {
    const { channelId, chat } = await openTestRoom('reaction-burst');
    const answers = ['臺大', '清大', '師大', '成大'];
    for (const [i, answer] of answers.entries()) await chat(`m${i}`, answer);
    expect(discordCalls('addReaction', channelId)).toHaveLength(REACTION_BURST);
    const sent = await waitFor(() => {
      const calls = discordCalls('addReaction', channelId);
      return calls.length > REACTION_BURST && calls;
    });
    expect(sent.map((call) => call.args[1])).toEqual(['m0', 'm1', 'm2', 'm3']);
  });

  it('a rate-limited reaction waits and is tried again', async () => {
    const { stub, channelId, chat } = await openTestRoom('reaction-retry');
    const original = devRecorder.addReaction;
    devRecorder.addReaction = async (...args) => {
      devRecorder.calls.push({ method: 'addReaction', args });
      return { ok: false, status: 429, retryAfterMs: 60_000 };
    };
    try {
      await chat('m1', '臺大');
    } finally {
      devRecorder.addReaction = original;
    }
    // Write the chat's scores first, so the reaction pause is what the alarm waits for.
    await flushNow(stub);
    const queued = await runInDurableObject(stub, async (instance, state) => ({
      items: instance.reactions.items,
      pausedUntil: instance.reactions.pausedUntil,
      alarm: await state.storage.getAlarm(),
    }));
    expect(queued.items).toEqual([{ channelId, messageId: 'm1', status: 'correct' }]);
    expect(queued.alarm).toBe(queued.pausedUntil);
    await runInDurableObject(stub, (instance, state) => {
      instance.reactions.pausedUntil = 0;
      saveRoom(state.storage.kv, { reactions: instance.reactions });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(discordCalls('addReaction', channelId).map((call) => call.args[1])).toEqual(['m1', 'm1']);
  });

  it('a 403 on a reaction stops reacting for a while instead of trying every reaction', async () => {
    const { stub, channelId, chat } = await openTestRoom('reaction-forbidden');
    const original = devRecorder.addReaction;
    devRecorder.addReaction = async (...args) => {
      devRecorder.calls.push({ method: 'addReaction', args });
      return { ok: false, status: 403, code: 50013 };
    };
    const before = Date.now();
    try {
      await chat('m1', '臺大');
      await chat('m2', '清大');
      await chat('m3', 'nope');
    } finally {
      devRecorder.addReaction = original;
    }
    expect(discordCalls('addReaction', channelId).map((call) => call.args[1])).toEqual(['m1']);
    // Write the chats' scores first and move the room's next check past the pause, so the
    // reaction pause is what the alarm waits for.
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.checkedAt = instance.reactions.pausedUntil;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    await flushNow(stub);
    const queued = await runInDurableObject(stub, async (instance, state) => ({
      items: instance.reactions.items.map((item) => item.messageId),
      pausedUntil: instance.reactions.pausedUntil,
      alarm: await state.storage.getAlarm(),
    }));
    expect(queued.items).toEqual(['m2', 'm3']);
    expect(queued.pausedUntil).toBeGreaterThanOrEqual(before + REACTION_BLOCK_MS);
    expect(queued.alarm).toBe(queued.pausedUntil);
  });

  it('a 403 because one author blocked the bot drops only that reaction', async () => {
    const { stub, channelId, chat } = await openTestRoom('reaction-author-blocked');
    const original = devRecorder.addReaction;
    let first = true;
    devRecorder.addReaction = async (...args) => {
      devRecorder.calls.push({ method: 'addReaction', args });
      if (first) {
        first = false;
        return { ok: false, status: 403, code: 90001 };
      }
      return { ok: true, data: {} };
    };
    try {
      await chat('m1', '臺大');
      await chat('m2', '清大');
      await chat('m3', 'nope');
    } finally {
      devRecorder.addReaction = original;
    }
    expect(discordCalls('addReaction', channelId).map((call) => call.args[1])).toEqual(['m1', 'm2', 'm3']);
    const queued = await runInDurableObject(stub, (instance) => ({
      items: instance.reactions.items,
      pausedUntil: instance.reactions.pausedUntil,
    }));
    expect(queued.items).toEqual([]);
    expect(queued.pausedUntil).toBe(0);
  });

  it('final standings are posted once per completed game', async () => {
    const { stub, channelId, chat } = await openTestRoom('final-standings');
    const universities = gameByKey('universities');
    const index = universities.rules.build(universities.answers);
    // One answer per university that names it alone and is a plain Chinese word.
    const names = universities.rules.ids(index).map((id) =>
      index.records.get(id).aliases.find((alias) => /^[一-鿿]{2,20}$/u.test(alias) && universities.rules.match(index, alias)?.id === id));
    expect(names.every(Boolean)).toBe(true);
    const finals = () => discordCalls('postMessage', channelId).filter((call) => call.args[1].startsWith(FINAL_STANDINGS));

    async function playAll(round) {
      for (let i = 0; i * 10 < names.length; i += 1) {
        await chat(`r${round}-m${i}`, names.slice(i * 10, i * 10 + 10).join(','), `r${round}-u${i}`, `player ${i}`);
      }
    }
    await playAll(1);
    expect(finals()).toHaveLength(1);
    expect(finals()[0].args[1]).toContain(`(unlocked ${names.length}/${names.length})`);
    await chat('again', names[0], 'late', 'late');
    expect(finals()).toHaveLength(1);

    await stub.hostCommand({ action: 'restart' });
    await playAll(2);
    expect(finals()).toHaveLength(2);
  });

  it('a fast player is ignored after eight messages', async () => {
    const { chat } = await openTestRoom('fast-player');
    for (let i = 1; i <= 8; i += 1) expect((await chat(`m${i}`, `nope${i}`)).ignored).toBeNull();
    expect(await chat('m9', 'nope9')).toEqual({ statuses: [], ignored: 'rate' });
    expect((await chat('m10', 'nope10', 'u2', 'bob')).ignored).toBeNull();
    expect(await chat('m9', 'nope9')).toEqual({ statuses: [], ignored: 'duplicate' });
  });

  it("the alarm forgets the players' message windows that have passed", async () => {
    const { stub, chat } = await openTestRoom('chat-windows');
    try {
      await chat('m1', 'nope1');
      const kept = [];
      await runInDurableObject(stub, (instance) => {
        const limiter = instance.chatLimiter;
        // A player whose last message is older than the window.
        limiter.allow('u-old', Date.now() - PLAYER_MESSAGE_WINDOW_MS - 1000);
        const real = limiter.prune;
        limiter.prune = (now) => {
          const size = real(now);
          kept.push(size);
          return size;
        };
      });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(kept).toEqual([1]);
    } finally {
      await stub.end('host');
    }
  });

  it('the room survives eviction', async () => {
    const { stub, channelId, chat } = await openTestRoom('eviction');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    await chat('m1', '臺大');
    await chat('m2', '清大');
    await nextMessage(viewer, (m) => m.kind === 'found' && m.entry.text === '清大');
    const lastSeq = Math.max(...viewer.messages.filter((m) => m.type === 'event').map((m) => m.seq));
    const stored = () =>
      runInDurableObject(stub, async (instance, state) => ({
        room: instance.room.exportState(),
        alarm: await state.storage.getAlarm(),
      }));
    const before = { info: await stub.info(), ...(await stored()) };
    expect(before.info.found.universities).toBe(2);

    await evictDurableObject(stub);

    expect(await stub.info()).toEqual(before.info);
    expect(await stored()).toEqual({ room: before.room, alarm: before.alarm });
    const tally = () => runInDurableObject(stub, (instance) => structuredClone(instance.tally));
    const replayed = { reactions: discordCalls('addReaction', channelId).length, tally: await tally() };
    expect(await chat('m2', '清大')).toEqual({ statuses: [], ignored: 'duplicate' });
    expect({ reactions: discordCalls('addReaction', channelId).length, tally: await tally() }).toEqual(replayed);
    const from = viewer.messages.length;
    expect((await chat('m3', '師大')).statuses).toEqual(['correct']);
    expect(await nextMessage(viewer, (m) => m.type === 'event', from)).toMatchObject({ kind: 'found', seq: lastSeq + 1 });
  });

  it('rotating the host secret', async () => {
    const { stub, hostSecret } = await openTestRoom('rotate');
    const oldHost = await connect(stub);
    await hello(oldHost, 'host', hostSecret);
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');

    const { hostSecret: fresh } = await stub.rotateHostSecret();
    expect(fresh).toMatch(SECRET);
    expect(fresh).not.toBe(hostSecret);
    expect((await closed(oldHost)).code).toBe(4003);

    const stale = await connect(stub);
    send(stale, { type: 'hello', role: 'host', token: hostSecret });
    expect((await closed(stale)).code).toBe(4003);

    const newHost = await connect(stub);
    await hello(newHost, 'host', fresh);
    send(newHost, { type: 'cmd', id: 'c1', action: 'start' });
    expect(await nextMessage(newHost, (m) => m.type === 'result')).toEqual({ type: 'result', id: 'c1', result: null });
    expect(viewer.closed).toBeNull();
  });

  it('festival images unlock with the item', async () => {
    const { stub, code, chat } = await openTestRoom('festival-images');
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-002')).toBe(false);
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-002')).toBe(false);
    expect((await chat('m1', '春天吶喊')).statuses).toEqual(['correct']);
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-002')).toBe(true);
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-003')).toBe(false);
    expect(await stub.canShowImage(code, 'universities', 'FE-A-002')).toBe(false);

    const viewer = await connect(stub);
    const snapshot = await hello(viewer, 'viewer');
    expect(snapshot.games.festivals.found[0].item.image).toBe(`img/FE-A-002.webp?room=${code}&r=${stub.id.toString()}`);
    expect(snapshot.games.universities.found).toEqual([]);

    await stub.end('host');
  });

  it('image urls carry the room object id', async () => {
    const { stub, chat } = await openTestRoom('festival-image-url');
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await chat('m1', '春天吶喊')).statuses).toEqual(['correct']);
    const viewer = await connect(stub);
    const snapshot = await hello(viewer, 'viewer');
    expect(snapshot.games.festivals.found[0].item.image).toMatch(/^img\/FE-[\w-]+\.webp\?room=[a-z0-9]{10}&r=[0-9a-f]{64}$/);
    await stub.end('host');
  });

  it('a reset hides the images again and a reveal shows the missed ones', async () => {
    const { stub, code, chat } = await openTestRoom('festival-image-reset');
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await chat('m1', '春天吶喊')).statuses).toEqual(['correct']);
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-002')).toBe(true);

    await stub.hostCommand({ action: 'restart' });
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-002')).toBe(false);

    expect(await stub.canShowImage(code, 'festivals', 'FE-A-003')).toBe(false);
    await stub.hostCommand({ action: 'reveal' });
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-003')).toBe(true);
    await stub.end('host');
  });

  it('visible images survive eviction', async () => {
    const { stub, code, chat } = await openTestRoom('festival-image-evict');
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await chat('m1', '春天吶喊')).statuses).toEqual(['correct']);
    await evictDurableObject(stub);
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-002')).toBe(true);
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-003')).toBe(false);

    await stub.hostCommand({ action: 'reveal' });
    await evictDurableObject(stub);
    expect(await stub.canShowImage(code, 'festivals', 'FE-A-003')).toBe(true);
    await stub.end('host');
  });

  it('the wrong room code shows nothing', async () => {
    const { stub, code, chat } = await openTestRoom('festival-image-code');
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await chat('m1', '春天吶喊')).statuses).toEqual(['correct']);
    expect(await stub.canShowImage(code === 'aaaaaaaaaa' ? 'bbbbbbbbbb' : 'aaaaaaaaaa', 'festivals', 'FE-A-002')).toBe(false);
    await stub.end('host');
  });

  it('idle rooms end', async () => {
    const { stub, code, channelId } = await openTestRoom('idle');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.lastActivityAt = Date.now() - 31 * 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect((await stub.info()).open).toBe(false);
    const row = await env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first();
    expect(row.ended_at).toBeTypeOf('number');
    const posts = discordCalls('postMessage', channelId);
    expect(posts).toHaveLength(1);
    expect(posts[0].args[1].startsWith('Room ended. Results:')).toBe(true);
    expect((await closed(viewer)).code).toBe(4004);
  });

  it('rooms end after twelve hours', async () => {
    const { stub } = await openTestRoom('lifetime');
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.createdAt = Date.now() - LIFETIME_MS - 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.info()).open).toBe(false);
    expect(await runInDurableObject(stub, (instance) => instance.meta.endReason)).toBe('lifetime');
  });

  it('a room whose D1 row was closed ends itself', async () => {
    const { stub, code, channelId } = await openTestRoom('orphaned');
    await closeRoom(env.DB, code, Date.now());
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.checkedAt = Date.now() - RECONCILE_MS - 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.info()).open).toBe(false);
    expect(await runInDurableObject(stub, (instance) => instance.meta.endReason)).toBe('orphaned');
    const posts = discordCalls('postMessage', channelId);
    expect(posts.some((call) => call.args[1].startsWith('Room ended. Results:'))).toBe(true);
  });

  it('a room stored before checkedAt existed is checked from its creation time', async () => {
    const { stub, code } = await openTestRoom('orphaned-legacy');
    await closeRoom(env.DB, code, Date.now());
    await runInDurableObject(stub, (instance, state) => {
      delete instance.meta.checkedAt;
      instance.meta.createdAt = Date.now() - RECONCILE_MS - 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, (instance) => instance.meta.endReason)).toBe('orphaned');
  });

  it('ending a room tells everyone, closes every connection and repeats the summary', async () => {
    const { stub, hostSecret, channelId, chat } = await openTestRoom('end');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    const host = await connect(stub);
    await hello(host, 'host', hostSecret);
    send(host, { type: 'cmd', id: 'c1', action: 'guess', text: '政大' });
    await nextMessage(host, (m) => m.type === 'result');
    await chat('m1', '臺大');

    const { summary } = await stub.end('host');
    expect(summary.games.map((g) => g.key)).toEqual(GAME_KEYS);
    // The host's guess counts as unlocked but is not in the per-user tally.
    expect(summary.games[0]).toMatchObject({ key: 'universities', title: '全台大專校院', found: 2, total: 139 });
    // Only what the summary text and the page show: no Discord user ID reaches the viewers.
    expect(summary.games[0].top).toEqual([{ name: 'alice', points: 1, correct: 1, attempts: 1 }]);
    const ended = await nextMessage(viewer, (m) => m.type === 'ended');
    expect(ended).toEqual({ type: 'ended', summary });
    expect(JSON.stringify(ended)).not.toMatch(/userId|"u1"/);
    const stored = await runInDurableObject(stub, (instance, state) => state.storage.kv.get('summary'));
    expect(JSON.stringify(stored)).not.toMatch(/userId|"u1"/);
    expect((await closed(viewer)).code).toBe(4004);
    expect((await closed(host)).code).toBe(4004);

    expect(await stub.end('idle')).toEqual({ summary });
    expect(discordCalls('postMessage', channelId)).toHaveLength(1);
    expect(await runInDurableObject(stub, (instance, state) => state.storage.getAlarm())).toBeNull();
    expect(await chat('m2', '清大')).toEqual({ statuses: [], ignored: 'not-open' });
    const late = await connect(stub);
    expect((await closed(late)).code).toBe(4004);
  });

  it('a long summary is posted in parts that each fit in a Discord message', async () => {
    const { stub, channelId } = await openTestRoom('long-summary');
    // Ten players with long names in every game.
    await runInDurableObject(stub, (instance, state) => {
      for (const key of GAME_KEYS) {
        instance.tally[key] = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [
          `${key}-${i}`, { name: `${i}${'名'.repeat(60)}`, points: 500 - i, correct: 100, attempts: 900, repeats: 0 },
        ]));
      }
      saveRoom(state.storage.kv, { tally: instance.tally });
    });
    await stub.end('host');
    const posts = discordCalls('postMessage', channelId).map((call) => call.args[1]);
    expect(posts).toHaveLength(GAME_KEYS.length);
    expect(posts[0].startsWith('Room ended. Results:\n')).toBe(true);
    for (const text of posts) expect(text.length).toBeLessThanOrEqual(2000);
  });

  it('an end that fails in D1 is finished by a retry that tells nobody twice', async () => {
    const { stub, code, channelId, openArgs, chat } = await openTestRoom('end-retry');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    await chat('m1', '臺大');
    // The idle alarm ends the room, and closing it in D1 fails once.
    await runInDurableObject(stub, (instance, state) => {
      const realEnv = instance.env;
      let failures = 1;
      const db = {
        prepare(sql) {
          if (failures === 0 || !sql.startsWith('UPDATE rooms SET ended_at')) return realEnv.DB.prepare(sql);
          failures -= 1;
          return {
            bind: () => ({
              run: async () => {
                throw new Error('D1 is down');
              },
            }),
          };
        },
        batch: (statements) => realEnv.DB.batch(statements),
      };
      instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
      instance.meta.lastActivityAt = Date.now() - 31 * 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    // The alarm logs the failure and sets its own next try instead of throwing.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, (instance, state) => state.storage.getAlarm())).toBeTypeOf('number');

    const endedAt = () => env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first('ended_at');
    const resultPosts = () =>
      discordCalls('postMessage', channelId).filter((call) => call.args[1].startsWith('Room ended. Results:'));
    expect(await endedAt()).toBeNull();
    expect(resultPosts()).toHaveLength(1);
    expect(await stub.info()).toMatchObject({ open: false, code, found: { universities: 1 } });
    expect((await closed(viewer)).code).toBe(4004);
    // Until the end is finished the room takes no answers, commands, viewers or new room.
    expect(await chat('m2', '清大')).toEqual({ statuses: [], ignored: 'not-open' });
    const command = await stub.hostCommand({ action: 'start' }).then(() => null, (err) => err);
    expect(command?.message).toMatch(/not open/);
    const reopen = await stub.open(openArgs).then(() => null, (err) => err);
    expect(reopen?.message).toMatch(/still ending/);
    const late = await connect(stub);
    expect((await closed(late)).code).toBe(4004);

    // The next try runs in a fresh instance.
    await evictDurableObject(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);

    expect(resultPosts()).toHaveLength(1);
    expect(viewer.messages.filter((m) => m.type === 'ended')).toHaveLength(1);
    expect(await endedAt()).toBeTypeOf('number');
    expect((await stub.info()).open).toBe(false);
    expect(await runInDurableObject(stub, (instance, state) => state.storage.getAlarm())).toBeNull();
    const { summary } = await stub.end('host');
    expect(summary.games[0]).toMatchObject({ key: 'universities', found: 1 });
    expect(resultPosts()).toHaveLength(1);

    const next = await openRoom(env.DB, { guildId: openArgs.guildId, channelId, hostUserId: 'host-2', now: Date.now() });
    const { hostSecret } = await stub.open({ ...openArgs, code: next.code });
    expect(hostSecret).toMatch(SECRET);
    expect(await stub.info()).toMatchObject({ open: true, code: next.code });
  });

  it('a channel can host a new room after the old one ended', async () => {
    const first = await openTestRoom('reopen');
    await first.chat('m1', '臺大');
    await first.stub.end('host');

    const { code } = await openRoom(env.DB, {
      guildId: first.guildId, channelId: first.channelId, hostUserId: 'host-2', now: Date.now(),
    });
    const { hostSecret } = await first.stub.open({ ...first.openArgs, code, hostUserId: 'host-2' });
    expect(hostSecret).toMatch(SECRET);
    expect(hostSecret).not.toBe(first.hostSecret);
    expect(await first.stub.info()).toMatchObject({
      open: true, code, current: 'universities', found: { universities: 0, livehouses: 0, festivals: 0 },
    });
    expect(await first.chat('m1', '臺大')).toEqual({ statuses: ['correct'], ignored: null });
  });

  it('an ended room keeps its summary but not the host', async () => {
    const { stub, code, guildId, channelId, chat } = await openTestRoom('ended-meta');
    await chat('m1', '臺大');
    await stub.end('host');
    const stored = await runInDurableObject(stub, async (instance, state) => ({
      meta: state.storage.kv.get('meta'),
      summary: state.storage.kv.get('summary'),
      alarm: await state.storage.getAlarm(),
    }));
    expect(stored.meta).not.toHaveProperty('hostUserId');
    expect(stored.meta).not.toHaveProperty('hostHash');
    expect(stored.meta).toMatchObject({ code, guildId, channelId, endReason: 'host' });
    expect(stored.meta.endedAt).toBeTypeOf('number');
    expect(stored.summary.games[0]).toMatchObject({ key: 'universities', found: 1 });
    expect(stored.alarm).toBeNull();
  });

  it('erase only removes an ended room', async () => {
    const { stub, code, chat } = await openTestRoom('erase');
    expect(await stub.erase()).toBe(false);
    expect(await stub.info()).toMatchObject({ open: true, code });

    // A half-ended room still has scores to write, so it is not erased either. The idle alarm ends
    // the room and its score write fails.
    await chat('m1', '臺大');
    const realEnv = await failScoreWrites(stub);
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.lastActivityAt = Date.now() - 31 * 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.info()).ending).toBe(true);
    expect(await stub.erase()).toBe(false);
    await runInDurableObject(stub, (instance) => {
      instance.env = realEnv;
    });
    await stub.end('idle');

    expect(await stub.erase()).toBe(true);
    expect((await stub.info()).code).toBeNull();
    const stored = await runInDurableObject(stub, (instance, state) => [state.storage.kv.get('meta'), state.storage.kv.get('summary')]);
    expect(stored).toEqual([undefined, undefined]);
  });

  it('dev mode returns the Discord calls of this channel', async () => {
    const { stub, channelId, chat } = await openTestRoom('dev-log');
    await chat('m1', '臺大');
    expect(await stub.devDiscordLog()).toEqual([{ method: 'addReaction', args: [channelId, 'm1', '✅'] }]);
  });
});

describe('room scores in D1', () => {
  it('chat scores reach D1 after the flush', async () => {
    const { stub, guildId, hostSecret, chat } = await openTestRoom('score-flush');
    await chat('m1', '臺大');
    const host = await connect(stub);
    await hello(host, 'host', hostSecret);
    send(host, { type: 'cmd', id: 'c1', action: 'guess', text: '政大' });
    expect((await nextMessage(host, (m) => m.type === 'result')).result).toMatchObject({ status: 'correct' });
    // The alarm wakes the room when the pending scores are due.
    const due = await runInDurableObject(stub, async (instance, state) => ({
      dueAt: instance.scores.dueAt,
      alarm: await state.storage.getAlarm(),
    }));
    expect(due.dueAt).toBeTypeOf('number');
    expect(due.alarm).toBe(due.dueAt);
    expect(await universityTop(guildId)).toEqual([]);

    await flushNow(stub);
    // The host's guess is not a Discord user's score.
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });

  it('switching games writes the scores at once', async () => {
    const { stub, guildId, chat } = await openTestRoom('score-switch');
    await chat('m1', '臺大');
    await stub.hostCommand({ action: 'switch', game: 'livehouses' });
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });

  it('a flush that reached D1 but was not cleared counts once', async () => {
    const { stub, code, guildId, chat } = await openTestRoom('score-once');
    await chat('m1', '臺大');
    const batch = await runInDurableObject(stub, (instance, state) => {
      const taken = takeBatch(instance.scores);
      saveRoom(state.storage.kv, { scores: instance.scores });
      return structuredClone(taken);
    });
    // The batch lands in D1, then the room restarts before it hears back.
    expect(await applyScoreBatch(env.DB, { roomCode: code, guildId, seq: batch.seq, games: batch.games, now: Date.now() }))
      .toBe('applied');
    await evictDurableObject(stub);

    await flushNow(stub);
    expect(await universityTop(guildId)).toEqual([aliceRow]);
    expect(await runInDurableObject(stub, (instance) => instance.scores.inflight)).toBeNull();
  });

  it('a failed flush keeps the scores and tries again', async () => {
    const { stub, guildId, chat } = await openTestRoom('score-retry');
    await chat('m1', '臺大');
    const realEnv = await failScoreWrites(stub);
    await flushNow(stub);
    expect(await universityTop(guildId)).toEqual([]);
    const failed = await runInDurableObject(stub, async (instance, state) => ({
      retryAt: instance.scores.retryAt,
      inflight: instance.scores.inflight,
      alarm: await state.storage.getAlarm(),
    }));
    expect(failed.retryAt).toBeTypeOf('number');
    expect(failed.inflight?.games).toEqual({ universities: { u1: { name: 'alice', points: 1, correct: 1, attempts: 1, repeats: 0 } } });
    expect(failed.alarm).toBe(failed.retryAt);

    await runInDurableObject(stub, (instance, state) => {
      instance.env = realEnv;
      instance.scores.retryAt = Date.now() - 1000;
      saveRoom(state.storage.kv, { scores: instance.scores });
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await universityTop(guildId)).toEqual([aliceRow]);
    expect(await runInDurableObject(stub, (instance) => instance.scores.retryAt)).toBeNull();
  });

  it('ending a room writes its last scores', async () => {
    const { stub, guildId, chat } = await openTestRoom('score-end');
    await chat('m1', '臺大');
    await stub.end('command');
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });

  it('an end whose flush fails is finished by the retry', async () => {
    const { stub, code, guildId, chat } = await openTestRoom('score-end-retry');
    await chat('m1', '臺大');
    const realEnv = await failScoreWrites(stub);
    const failure = await stub.end('command').then(() => null, (err) => err);
    expect(failure?.message).toMatch(/D1 batch is down/);
    expect((await stub.info()).ending).toBe(true);
    expect(await universityTop(guildId)).toEqual([]);
    const endedAt = () => env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first('ended_at');
    expect(await endedAt()).toBeNull();

    await runInDurableObject(stub, (instance) => {
      instance.env = realEnv;
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await stub.info()).toMatchObject({ open: false, ending: false });
    expect(await endedAt()).toBeTypeOf('number');
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });

  it('dropped pending scores never reach D1', async () => {
    const { stub, guildId, chat } = await openTestRoom('score-drop');
    await chat('m1', '臺大');
    await stub.dropPendingScores('livehouses'); // another game: nothing to drop
    await flushNow(stub);
    expect(await universityTop(guildId)).toEqual([aliceRow]);

    await chat('m2', '清大');
    await stub.dropPendingScores('universities');
    await flushNow(stub);
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });

  // This file's D1 is close to MAX_ROOMS_TOTAL open rooms, so these end their room even when they fail.
  it('dropping pending scores waits for a score write in progress', async () => {
    const { stub, guildId, chat } = await openTestRoom('drop-waits');
    try {
      await chat('m1', '臺大');
      // Switching games sends the score to D1; the batch waits at a gate on the way.
      let openGate;
      await runInDurableObject(stub, (instance) => {
        const gate = new Promise((resolve) => {
          openGate = resolve;
        });
        const realEnv = instance.env;
        const db = {
          prepare: (sql) => realEnv.DB.prepare(sql),
          batch: async (statements) => {
            await gate;
            return realEnv.DB.batch(statements);
          },
        };
        instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
        instance.hostCommand({ action: 'switch', game: 'livehouses' });
      });
      let dropped = false;
      const dropping = stub.dropPendingScores(null).then(() => {
        dropped = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(dropped).toBe(false);
      await runInDurableObject(stub, () => openGate());
      await dropping;
      // The batch sent before the drop has landed, so a caller deleting D1 rows now removes it too.
      expect(await universityTop(guildId)).toEqual([aliceRow]);
    } finally {
      await stub.end('host');
    }
  });

  it('forgetting a player needs a user ID and changes nothing without one', async () => {
    const { stub, chat } = await openTestRoom('forget-no-id');
    try {
      await chat('m1', '臺大', 'u1', 'alice');
      await chat('m2', '政大', 'u2', 'bob');
      const state = () => runInDurableObject(stub, (instance, s) => ({
        tally: instance.tally,
        scores: instance.scores,
        global: instance.global,
        host: instance.meta.hostUserId,
        stored: ['meta', 'tally', 'scores', 'global'].map((key) => s.storage.kv.get(key)),
      }));
      const before = await state();
      expect(Object.keys(before.tally.universities).sort()).toEqual(['u1', 'u2']);
      expect(Object.keys(before.scores.pending.universities).sort()).toEqual(['u1', 'u2']);
      expect(before.global.players).toEqual(['u1', 'u2']);
      for (const userId of [undefined, null, '', 42]) {
        const error = await stub.forgetUser(userId).then(() => null, (err) => err);
        expect(error?.message).toMatch(/user ID/);
      }
      expect(await state()).toEqual(before);
    } finally {
      await stub.end('host');
    }
  });

  it('dropping pending scores takes only null or a known game', async () => {
    const { stub, chat } = await openTestRoom('drop-bad-game');
    try {
      await chat('m1', '臺大', 'u1', 'alice');
      await chat('m2', '政大', 'u2', 'bob');
      const scores = () => runInDurableObject(stub, (instance, s) => [instance.scores, s.storage.kv.get('scores')]);
      const before = await scores();
      for (const game of [undefined, '', 'nope']) {
        const error = await stub.dropPendingScores(game).then(() => null, (err) => err);
        expect(error?.message).toMatch(/unknown game/);
      }
      expect(await scores()).toEqual(before);
    } finally {
      await stub.end('host');
    }
  });

  it('scores survive eviction', async () => {
    const { stub, guildId, chat } = await openTestRoom('score-eviction');
    await chat('m1', '臺大');
    await evictDurableObject(stub);
    await flushNow(stub);
    expect(await universityTop(guildId)).toEqual([aliceRow]);
  });
});

// Every room here ends in a finally: this file's D1 is close to MAX_ROOMS_TOTAL open rooms.
describe('room scores on the cross-server leaderboard', () => {
  /**
   * An open room and count (at most four) public players with IDs of its own (global_scores is
   * kept per player, not per server). The server has the leaderboard on unless told otherwise.
   */
  async function leaderboardRoom(name, { leaderboard = true, count = 3 } = {}) {
    const room = await openTestRoom(name);
    const now = Date.now();
    if (leaderboard) await setLeaderboard(env.DB, room.guildId, true, now);
    const players = ['a', 'b', 'c', 'd'].slice(0, count).map((p) => `${name}-${p}`);
    for (const userId of players) await setProfile(env.DB, userId, { isPublic: true, displayName: userId }, now);
    return { ...room, players };
  }

  /** Each player's points on the cross-server leaderboard, over every game and day; players without any are left out. */
  async function globalPoints(userIds) {
    const marks = userIds.map(() => '?').join(', ');
    const { results } = await env.DB
      .prepare(`SELECT user_id, SUM(points) AS points FROM global_scores WHERE user_id IN (${marks}) GROUP BY user_id`)
      .bind(...userIds)
      .all();
    return Object.fromEntries(results.map((row) => [row.user_id, row.points]));
  }

  /** End the room with D1 working again, also when the test failed while its writes were failing. */
  async function endRoom(stub, realEnv) {
    if (realEnv !== null) {
      await runInDurableObject(stub, (instance) => {
        instance.env = realEnv;
      });
    }
    await stub.end('host');
  }

  /** Swap the room's env for one whose read of the server settings fails; an eviction undoes it. */
  async function failSettingsReads(stub) {
    await runInDurableObject(stub, (instance) => {
      const realEnv = instance.env;
      const db = {
        prepare: (sql) => {
          if (sql.includes('FROM guild_settings')) throw new Error('D1 read is down');
          return realEnv.DB.prepare(sql);
        },
        batch: (statements) => realEnv.DB.batch(statements),
      };
      instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
    });
  }

  // An eviction gives the room its real env back; an ended room's end() only returns its summary.
  async function endForGood(stub) {
    await evictDurableObject(stub);
    await stub.end('host');
  }

  /**
   * Run the room's alarm write of its pending scores with its first read of profiles held at a
   * gate, and send it answers (and an end, with end) while the read waits. All of it runs inside
   * the room, so it comes in this order, and the gate opens only after the answers and once the
   * end's last write has joined the held one; no real time is waited for.
   */
  async function duringReads(stub, answers, { end = false } = {}) {
    await runInDurableObject(stub, async (instance) => {
      let atGate;
      const reached = new Promise((resolve) => {
        atGate = resolve;
      });
      let openGate;
      const gate = new Promise((resolve) => {
        openGate = resolve;
      });
      let held = false;
      const realEnv = instance.env;
      const db = {
        prepare(sql) {
          if (held || !sql.includes('FROM profiles')) return realEnv.DB.prepare(sql);
          held = true;
          return {
            bind: (...args) => ({
              all: async () => {
                atGate();
                await gate;
                return realEnv.DB.prepare(sql).bind(...args).all();
              },
            }),
          };
        },
        batch: (statements) => realEnv.DB.batch(statements),
      };
      instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
      instance.scores.dueAt = Date.now() - 1000;
      const writing = instance.alarm();
      await reached;
      const { guildId, channelId } = instance.meta;
      for (const answer of answers) await instance.chatMessage({ guildId, channelId, ...answer });
      let ending = null;
      if (end) {
        // The end's last write shares the write in progress (#flushScores keeps scoreWrite); this
        // stand-in for it tells when the end waits on it.
        let joined;
        const join = new Promise((resolve) => {
          joined = resolve;
        });
        const inProgress = instance.scoreWrite;
        instance.scoreWrite = {
          then: (resolve, reject) => {
            joined();
            return inProgress.then(resolve, reject);
          },
        };
        ending = instance.end('command');
        await Promise.race([join, ending]);
      }
      openGate();
      await writing;
      await ending;
    });
  }

  it('points before the room qualified count once it does', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('global-qualify');
    const [u1, u2, u3] = players;
    try {
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await flushNow(stub);
      expect(await universityTop(guildId)).toHaveLength(2);
      expect(await globalPoints(players)).toEqual({});

      await chat('m3', '師大', u3, 'carol');
      await flushNow(stub);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });

      // The next write (a wrong guess) counts the earlier points no second time.
      await chat('m4', 'nope', u1, 'alice');
      await flushNow(stub);
      expect((await universityTop(guildId)).find((row) => row.userId === u1).attempts).toBe(2);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await stub.end('host');
    }
  });

  it('a retried batch adds global points once', async () => {
    const { stub, code, guildId, chat, players } = await leaderboardRoom('global-retry');
    const [u1, u2, u3] = players;
    let realEnv = null;
    try {
      // Failing from the start: a real alarm that came first could only fail the same way.
      realEnv = await failScoreWrites(stub);
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      // The room takes the batch with its leaderboard part, but its write fails ...
      await flushNow(stub);
      const batch = await runInDurableObject(stub, (instance) => structuredClone(instance.scores.inflight));
      expect(batch.globalRows.map((row) => row.userId).sort()).toEqual([...players].sort());
      // ... and the same batch lands in D1 anyway; the room restarts before it hears back.
      const { seq, games, globalRows, day } = batch;
      expect(await applyScoreBatch(env.DB, { roomCode: code, guildId, seq, games, globalRows, day, now: Date.now() }))
        .toBe('applied');
      await evictDurableObject(stub);

      await runInDurableObject(stub, (instance, state) => {
        instance.scores.retryAt = Date.now() - 1000;
        saveRoom(state.storage.kv, { scores: instance.scores });
      });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await runInDurableObject(stub, (instance) => instance.scores.inflight)).toBeNull();
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });

      // The points of that batch stay counted after the restart.
      await chat('m4', 'nope', u1, 'alice');
      await flushNow(stub);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await endRoom(stub, realEnv);
    }
  });

  it('a server without the leaderboard adds nothing', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('global-off', { leaderboard: false });
    try {
      for (const [i, answer] of ['臺大', '清大', '師大'].entries()) await chat(`m${i}`, answer, players[i], `player ${i}`);
      await flushNow(stub);
      expect(await universityTop(guildId)).toHaveLength(3);
      expect(await globalPoints(players)).toEqual({});
    } finally {
      await stub.end('host');
    }
  });

  it('host guesses never count', async () => {
    const { stub, chat, players } = await leaderboardRoom('global-host');
    const [u1, u2, u3] = players;
    // The room's opener is a public player too.
    await setProfile(env.DB, 'host-1', { isPublic: true, displayName: 'host' }, Date.now());
    try {
      // The host page's guess command, without its socket (and that socket's wait limit).
      for (const text of ['政大', '成大', '交大']) {
        expect(await stub.hostCommand({ action: 'guess', text })).toMatchObject({ status: 'correct' });
      }
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await flushNow(stub);
      // The host's answers neither make a third player nor reach the board.
      expect(await globalPoints(['host-1', ...players])).toEqual({});

      await chat('m3', '師大', u3, 'carol');
      await flushNow(stub);
      expect(await globalPoints(['host-1', ...players])).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await stub.end('host');
    }
  });

  it('a message from a player already counted does not store the leaderboard part again', async () => {
    const { stub, chat, players } = await leaderboardRoom('global-saves');
    const [u1, u2] = players;
    const stored = () => runInDurableObject(stub, (instance, state) => state.storage.kv.get('global'));
    try {
      expect(await stored()).toEqual({ players: [], credited: {} });
      await chat('m1', '臺大', u1, 'alice');
      expect(await stored()).toEqual({ players: [u1], credited: {} });

      // A stand-in value shows whether a message writes the part again.
      const standIn = { players: ['stand-in'], credited: {} };
      await runInDurableObject(stub, (instance, state) => saveRoom(state.storage.kv, { global: standIn }));
      await chat('m2', '清大', u1, 'alice');
      await chat('m3', 'nope', u2, 'bob');
      expect(await stored()).toEqual(standIn);

      await chat('m4', '師大', u2, 'bob');
      expect(await stored()).toEqual({ players: [u1, u2], credited: {} });
    } finally {
      await stub.end('host');
    }
  });

  it('forgetting a player takes them out of the leaderboard part and its unsent rows', async () => {
    const { stub, chat, players } = await leaderboardRoom('global-forget');
    const [u1, u2, u3] = players;
    let realEnv = null;
    try {
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await flushNow(stub);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });

      // A batch with new points of u1 and u2 fails and waits for its retry.
      realEnv = await failScoreWrites(stub);
      await chat('m4', '成大', u1, 'alice');
      await chat('m5', '政大', u2, 'bob');
      await flushNow(stub);
      await stub.forgetUser(u2);
      const room = await runInDurableObject(stub, (instance, state) => {
        instance.env = realEnv;
        instance.scores.retryAt = Date.now() - 1000;
        saveRoom(state.storage.kv, { scores: instance.scores });
        return { global: state.storage.kv.get('global'), rows: instance.scores.inflight.globalRows };
      });
      const one = { points: 1, correct: 1 };
      expect(room.global).toEqual({
        players: [u1, u3], qualified: true, credited: { universities: { [u1]: { points: 2, correct: 2 }, [u3]: one } },
      });
      expect(room.rows).toEqual([{ userId: u1, game: 'universities', points: 1, correct: 1 }]);

      // The retry adds u1's new point only; u2's row from before is D1's to delete (/profile delete).
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await globalPoints(players)).toEqual({ [u1]: 2, [u2]: 1, [u3]: 1 });
    } finally {
      await endRoom(stub, realEnv);
    }
  });

  // Ruling P-B29: one player deleting their data does not take the room back below the threshold.
  it('a qualified room keeps counting after one of its three players deletes their data', async () => {
    const { stub, chat, players } = await leaderboardRoom('global-forget-qualified');
    const [u1, u2, u3] = players;
    try {
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await flushNow(stub);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });

      await stub.forgetUser(u3);
      const stored = await runInDurableObject(stub, (instance, state) => state.storage.kv.get('global'));
      expect(stored).toMatchObject({ players: [u1, u2], qualified: true });
      await chat('m4', '成大', u1, 'alice');
      await chat('m5', '政大', u2, 'bob');
      await flushNow(stub);
      // u3's row from before is D1's to delete (/profile delete); the other two keep counting.
      expect(await globalPoints(players)).toEqual({ [u1]: 2, [u2]: 2, [u3]: 1 });
    } finally {
      await stub.end('host');
    }
  });

  it('a room below three players reads no settings or profiles', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('global-small');
    const [u1, u2, u3] = players;
    const queries = [];
    try {
      await runInDurableObject(stub, (instance) => {
        const realEnv = instance.env;
        const db = {
          prepare: (sql) => {
            queries.push(sql);
            return realEnv.DB.prepare(sql);
          },
          batch: (statements) => realEnv.DB.batch(statements),
        };
        instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
      });
      const reads = () => queries.filter((sql) => /FROM (guild_settings|profiles)\b/.test(sql));
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await flushNow(stub);
      expect(await universityTop(guildId)).toHaveLength(2);
      expect(reads()).toEqual([]);

      await chat('m3', '師大', u3, 'carol');
      await flushNow(stub);
      expect(reads()).toHaveLength(2);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await stub.end('host');
    }
  });

  // Ruling P-B11: an ending room keeps the tally's points (without names) for its last write.
  it('a room that ends at once credits the points of its last scores', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('end-at-once');
    const [u1, u2, u3] = players;
    try {
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await stub.end('command');
      expect(await universityTop(guildId)).toHaveLength(3);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  it('an answer after the last flush and before the end is credited', async () => {
    const { stub, chat, players } = await leaderboardRoom('end-last-answer');
    const [u1, u2, u3] = players;
    try {
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await flushNow(stub);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
      await chat('m4', '成大', u1, 'alice');
      await stub.end('command');
      expect(await globalPoints(players)).toEqual({ [u1]: 2, [u2]: 1, [u3]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  it('a room that reaches its third player just before the end credits all three', async () => {
    const { stub, chat, players } = await leaderboardRoom('end-third-player');
    const [u1, u2, u3] = players;
    try {
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await flushNow(stub);
      expect(await globalPoints(players)).toEqual({});
      await chat('m3', '師大', u3, 'carol');
      await stub.end('command');
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  it('forgetting a player while the room is ending leaves them off the leaderboard', async () => {
    const { stub, chat, players } = await leaderboardRoom('end-forget', { count: 4 });
    const [u1, u2, u3, u4] = players;
    try {
      // The end stops before its last write, which waits for the retry. Failing from the start:
      // a real alarm that came before the end could only fail the same way.
      await failSettingsReads(stub);
      for (const [i, answer] of ['臺大', '清大', '師大', '成大'].entries()) await chat(`m${i}`, answer, players[i], `player ${i}`);
      const failure = await stub.end('command').then(() => null, (err) => err);
      expect(failure?.message).toMatch(/D1 read is down/);
      await stub.forgetUser(u2);
      const stored = await runInDurableObject(stub, (instance, state) => state.storage.kv.get('global'));
      expect(stored.players).toEqual([u1, u3, u4]);
      expect(Object.keys(stored.endTally.universities)).toEqual([u1, u3, u4]);

      await evictDurableObject(stub);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await stub.info()).toMatchObject({ open: false, ending: false });
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u3]: 1, [u4]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  it('a failed read during the end keeps the room ending and a later try credits the points once', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('end-read-fails');
    const [u1, u2, u3] = players;
    try {
      // Failing from the start: a real alarm that came before the end could only fail the same way.
      await failSettingsReads(stub);
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      const failure = await stub.end('command').then(() => null, (err) => err);
      expect(failure?.message).toMatch(/D1 read is down/);
      expect((await stub.info()).ending).toBe(true);
      expect(await universityTop(guildId)).toEqual([]);
      expect(await globalPoints(players)).toEqual({});

      // The copy of the points is stored, so a restarted room still has it.
      await evictDurableObject(stub);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await stub.info()).toMatchObject({ open: false, ending: false });
      expect(await universityTop(guildId)).toHaveLength(3);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  // Ruling P-B13: answers that come while a write reads D1, and points a reset left behind.
  const duringAnswers = (u1, u4) => [
    // u1 was looked up for this write; u4 answers for the first time.
    { messageId: 'm4', authorId: u1, name: 'alice', content: '成大' },
    { messageId: 'm5', authorId: u4, name: 'dave', content: '政大' },
  ];

  it('an answer during the reads of a write reaches the leaderboard by the end', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('reads-answer', { count: 4 });
    const [u1, u2, u3, u4] = players;
    try {
      await holdFlush(stub);
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await duringReads(stub, duringAnswers(u1, u4));
      const top = await universityTop(guildId);
      expect(top).toHaveLength(4);
      expect(top.find((row) => row.userId === u1).points).toBe(2);
      // u4's public status was not read, so their point waits for a later write instead of being
      // passed over as private.
      expect(await globalPoints(players)).toEqual({ [u1]: 2, [u2]: 1, [u3]: 1 });
      // Nothing is pending when the room ends.
      await stub.end('command');
      expect(await globalPoints(players)).toEqual({ [u1]: 2, [u2]: 1, [u3]: 1, [u4]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  it('an end during the reads of a write credits every point once', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('reads-end', { count: 4 });
    const [u1, u2, u3, u4] = players;
    try {
      await holdFlush(stub);
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await duringReads(stub, duringAnswers(u1, u4), { end: true });
      expect(await stub.info()).toMatchObject({ open: false, ending: false });
      const top = await universityTop(guildId);
      expect(top).toHaveLength(4);
      expect(top.find((row) => row.userId === u1).points).toBe(2);
      expect(await globalPoints(players)).toEqual({ [u1]: 2, [u2]: 1, [u3]: 1, [u4]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  it('a reset keeps the points of the game for the leaderboard', async () => {
    const { stub, guildId, chat, players } = await leaderboardRoom('reset-credit');
    const [u1, u2, u3] = players;
    try {
      await holdFlush(stub);
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      // /reset drops the server's scores not in D1 yet; the room then ends with nothing pending.
      await stub.dropPendingScores('universities');
      await stub.end('command');
      expect(await universityTop(guildId)).toEqual([]);
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await endForGood(stub);
    }
  });

  // Ruling P-B20: /reset (one game) and a server removal (every game, privacy.js endRemovedRoom)
  // also leave alone the leaderboard rows of a failed batch that waits for its retry.
  for (const [label, game] of [['a reset', 'universities'], ['a server removal', null]]) {
    it(`${label} while a failed batch waits keeps its leaderboard points`, async () => {
      const { stub, guildId, chat, players } = await leaderboardRoom(`waiting-drop-${game ?? 'all'}`);
      const [u1, u2, u3] = players;
      let realEnv = null;
      try {
        // Failing from the start: a real alarm that came first could only fail the same way.
        realEnv = await failScoreWrites(stub);
        await chat('m1', '臺大', u1, 'alice');
        await chat('m2', '清大', u2, 'bob');
        await chat('m3', '師大', u3, 'carol');
        await flushNow(stub);
        await stub.dropPendingScores(game);
        const rows = await runInDurableObject(stub, (instance, state) => {
          instance.env = realEnv;
          instance.scores.retryAt = Date.now() - 1000;
          saveRoom(state.storage.kv, { scores: instance.scores });
          return instance.scores.inflight?.globalRows ?? null;
        });
        expect(rows?.map((row) => row.userId).sort()).toEqual([...players].sort());
        expect(await runDurableObjectAlarm(stub)).toBe(true);
        expect(await universityTop(guildId)).toEqual([]);
        expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
      } finally {
        await endRoom(stub, realEnv);
      }
    });
  }

  it('a batch of only leaderboard rows retried after a failure adds once', async () => {
    const { stub, code, guildId, chat, players } = await leaderboardRoom('rows-only-retry');
    const [u1, u2, u3] = players;
    try {
      await failScoreWrites(stub);
      await holdFlush(stub);
      await chat('m1', '臺大', u1, 'alice');
      await chat('m2', '清大', u2, 'bob');
      await chat('m3', '師大', u3, 'carol');
      await stub.dropPendingScores('universities');
      const failure = await stub.end('command').then(() => null, (err) => err);
      expect(failure?.message).toMatch(/D1 batch is down/);
      const batch = await runInDurableObject(stub, (instance) => structuredClone(instance.scores.inflight));
      expect(batch.games).toEqual({});
      expect(batch.globalRows.map((row) => row.userId).sort()).toEqual([...players].sort());
      // The batch lands in D1 anyway; the room restarts, with D1 working, before it hears back.
      const { seq, games, globalRows, day } = batch;
      expect(await applyScoreBatch(env.DB, { roomCode: code, guildId, seq, games, globalRows, day, now: Date.now() }))
        .toBe('applied');
      await evictDurableObject(stub);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await stub.info()).toMatchObject({ open: false, ending: false });
      expect(await globalPoints(players)).toEqual({ [u1]: 1, [u2]: 1, [u3]: 1 });
    } finally {
      await endForGood(stub);
    }
  });
});

// Every room here ends in a finally: this file's D1 is close to MAX_ROOMS_TOTAL open rooms.
describe('room in the lobby', () => {
  const LISTED = { lobby: true, guildName: 'Room Server' };
  const lobbyRow = (code) =>
    env.DB.prepare('SELECT guild_name, game, found, total, viewers, updated_at FROM lobby_rooms WHERE code = ?').bind(code).first();
  const lobbyState = (stub) =>
    runInDurableObject(stub, async (instance, state) => ({
      lobbyAt: instance.lobbyAt,
      dirty: instance.lobbyDirty,
      alarm: await state.storage.getAlarm(),
    }));

  /** Put the room's last lobby write a refresh and a second back, so a changed room writes at its next alarm. */
  const lobbyDue = (stub) =>
    runInDurableObject(stub, (instance) => {
      instance.lobbyAt = Date.now() - LOBBY_REFRESH_MS - 1000;
    });

  async function refreshLobby(stub) {
    await lobbyDue(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
  }

  it('lobby rows follow the room', async () => {
    const { stub, code, chat } = await openTestRoom('lobby-follow', 'universities', LISTED);
    try {
      // open writes the row at once.
      expect(await lobbyRow(code)).toMatchObject({ guild_name: 'Room Server', game: 'universities', found: 0, total: 139, viewers: 0 });

      await chat('m1', '臺大');
      await refreshLobby(stub);
      expect((await lobbyRow(code)).found).toBe(1);

      // A change right after a write waits for the next refresh.
      await chat('m2', '清大');
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect((await lobbyRow(code)).found).toBe(1);
      // The alarm comes back by the refresh at the latest (the score flush may come first).
      const { lobbyAt, dirty, alarm } = await lobbyState(stub);
      expect(dirty).toBe(true);
      expect(alarm).toBeLessThanOrEqual(lobbyAt + LOBBY_REFRESH_MS);
      await refreshLobby(stub);
      expect((await lobbyRow(code)).found).toBe(2);

      const viewer = await connect(stub);
      await hello(viewer, 'viewer');
      await refreshLobby(stub);
      expect((await lobbyRow(code)).viewers).toBe(1);

      viewer.ws.close(1000, 'bye');
      await closed(viewer);
      await refreshLobby(stub);
      expect((await lobbyRow(code)).viewers).toBe(0);

      await stub.hostCommand({ action: 'switch', game: 'livehouses' });
      await refreshLobby(stub);
      const total = await runInDurableObject(stub, (instance) => instance.totals.livehouses);
      expect(await lobbyRow(code)).toMatchObject({ game: 'livehouses', found: 0, total });
    } finally {
      await stub.end('host');
    }
    expect(await lobbyRow(code)).toBeNull();
  });

  it('a room off the lobby writes no row and has no lobby time in its alarm', async () => {
    const { stub, code, chat } = await openTestRoom('lobby-unlisted');
    try {
      await chat('m1', '臺大');
      // A lobby time in the past would bring the alarm back at once if it counted here.
      await refreshLobby(stub);
      expect(await lobbyRow(code)).toBeNull();
      const { alarm, dueAt } = await runInDurableObject(stub, async (instance, state) => ({
        alarm: await state.storage.getAlarm(),
        dueAt: instance.scores.dueAt,
      }));
      expect(alarm).toBe(dueAt);
    } finally {
      await stub.end('host');
    }
  });

  it('a failed lobby write is tried again a refresh later, not at once', async () => {
    const guildId = 'guild-lobby-retry';
    const channelId = 'channel-lobby-retry';
    const now = Date.now();
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now });
    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    let realEnv = null;
    await runInDurableObject(stub, (instance) => {
      realEnv = instance.env;
      const db = {
        prepare: (sql) => {
          if (sql.startsWith('INSERT INTO lobby_rooms')) throw new Error('D1 is down');
          return realEnv.DB.prepare(sql);
        },
        batch: (statements) => realEnv.DB.batch(statements),
      };
      instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
    });
    try {
      // The open succeeds without its row (Ruling P-B5), and the next try is a refresh later, so the
      // alarm cannot fire in a loop (Ruling P-B19).
      const { hostSecret } = await stub.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now, ...LISTED });
      expect(hostSecret).toMatch(SECRET);
      expect(await lobbyRow(code)).toBeNull();
      expect(await lobbyState(stub)).toEqual({ lobbyAt: now, dirty: true, alarm: now + LOBBY_REFRESH_MS });

      // A failed try from the alarm waits a refresh as well.
      await lobbyDue(stub);
      const before = Date.now();
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      const failed = await lobbyState(stub);
      expect(failed.lobbyAt).toBeGreaterThanOrEqual(before);
      expect(failed).toEqual({ lobbyAt: failed.lobbyAt, dirty: true, alarm: failed.lobbyAt + LOBBY_REFRESH_MS });
      expect(await lobbyRow(code)).toBeNull();

      // With D1 back the next try writes the row, and the room then waits a heartbeat.
      await runInDurableObject(stub, (instance) => {
        instance.env = realEnv;
      });
      await refreshLobby(stub);
      expect(await lobbyRow(code)).toMatchObject({ found: 0, viewers: 0 });
      const written = await lobbyState(stub);
      expect(written).toEqual({ lobbyAt: written.lobbyAt, dirty: false, alarm: written.lobbyAt + LOBBY_HEARTBEAT_MS });
    } finally {
      await runInDurableObject(stub, (instance) => {
        if (realEnv !== null) instance.env = realEnv;
      });
      await stub.end('host');
    }
  });

  it('a lobby write that fails without an Error is handled like any failure', async () => {
    const guildId = 'guild-lobby-odd-failure';
    const channelId = 'channel-lobby-odd-failure';
    const now = Date.now();
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now });
    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runInDurableObject(stub, (instance) => {
        const realEnv = instance.env;
        const db = {
          prepare: (sql) => {
            if (!sql.startsWith('INSERT INTO lobby_rooms')) return realEnv.DB.prepare(sql);
            return { bind: () => ({ run: () => Promise.reject(undefined) }) };
          },
          batch: (statements) => realEnv.DB.batch(statements),
        };
        instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
      });
      const { hostSecret } = await stub.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now, ...LISTED });
      expect(hostSecret).toMatch(SECRET);
      expect(await lobbyState(stub)).toEqual({ lobbyAt: now, dirty: true, alarm: now + LOBBY_REFRESH_MS });
      expect(errors.mock.calls).toContainEqual(['[room] writing the lobby row failed; it is tried again later', undefined]);
    } finally {
      errors.mockRestore();
      await evictDurableObject(stub);
      await stub.end('host');
    }
  });

  it('the alarm is set before the first lobby write', async () => {
    const guildId = 'guild-lobby-gate';
    const channelId = 'channel-lobby-gate';
    const now = Date.now();
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now });
    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    try {
      const heldAlarm = await runInDurableObject(stub, async (instance, state) => {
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
            const statement = realEnv.DB.prepare(sql);
            if (!sql.startsWith('INSERT INTO lobby_rooms')) return statement;
            return {
              bind: (...args) => ({
                run: async () => {
                  atGate();
                  await gate;
                  return statement.bind(...args).run();
                },
              }),
            };
          },
          batch: (statements) => realEnv.DB.batch(statements),
        };
        instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
        try {
          const opening = instance.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now, ...LISTED });
          // The open waits at its first lobby write. An object reset now (a deploy) keeps the stored
          // open room, so its alarm must already be stored with it.
          expect(await Promise.race([reached.then(() => 'gate'), opening.then(() => 'done')])).toBe('gate');
          const alarm = await state.storage.getAlarm();
          openGate();
          await opening;
          return alarm;
        } finally {
          openGate();
          instance.env = realEnv;
        }
      });
      expect(heldAlarm).toBe(now + LOBBY_REFRESH_MS);
      // After the write the alarm is set again from its result: a heartbeat later.
      expect(await lobbyRow(code)).toMatchObject({ found: 0, viewers: 0 });
      expect(await lobbyState(stub)).toEqual({ lobbyAt: now, dirty: false, alarm: now + LOBBY_HEARTBEAT_MS });
    } finally {
      await stub.end('host');
    }
  });

  it('a lobby write stores nothing in the room but its next alarm', async () => {
    const { stub, code } = await openTestRoom('lobby-no-store', 'universities', LISTED);
    try {
      const storedMeta = () => runInDurableObject(stub, (instance, state) => loadRoom(state.storage.kv).meta);
      const metaBefore = await storedMeta();
      const before = Date.now();
      const { puts, alarms } = await runInDurableObject(stub, async (instance, state) => {
        instance.lobbyAt = Date.now() - LOBBY_REFRESH_MS - 1000;
        instance.lobbyDirty = true;
        const put = vi.spyOn(state.storage.kv, 'put');
        const setAlarm = vi.spyOn(state.storage, 'setAlarm');
        try {
          await instance.alarm();
          return { puts: put.mock.calls.map(([key]) => key), alarms: setAlarm.mock.calls.length };
        } finally {
          put.mockRestore();
          setAlarm.mockRestore();
        }
      });
      // One D1 row and one setAlarm. The write's time goes into meta only with the next save of
      // meta that happens anyway, a chat message or the periodic check (Ruling P-B28).
      expect((await lobbyRow(code)).updated_at).toBeGreaterThanOrEqual(before);
      expect(puts).toEqual([]);
      expect(alarms).toBe(1);
      expect(await storedMeta()).toEqual(metaBefore);
    } finally {
      await stub.end('host');
    }
  });

  // Ruling P-B28: a room that starts again (hibernation, eviction) reads the last lobby write's
  // time from meta, so it does not write the lobby at once.
  it('a reloaded room whose lobby was written lately does not write it at once', async () => {
    const { stub, code, chat } = await openTestRoom('lobby-reload', 'universities', LISTED);
    try {
      // The room has been open for a while and its last lobby write was just now.
      const lobbyAt = await runInDurableObject(stub, (instance) => {
        instance.meta.createdAt = Date.now() - 10 * 60_000;
        instance.lobbyAt = Date.now();
        return instance.lobbyAt;
      });
      // A chat message saves meta, and with it the time of that write.
      await chat('m1', 'nope');
      expect((await runInDurableObject(stub, (instance, state) => loadRoom(state.storage.kv).meta)).lobbyAt).toBe(lobbyAt);
      const written = (await lobbyRow(code)).updated_at;

      await evictDurableObject(stub);
      await chat('m2', 'nope again');
      const woken = await lobbyState(stub);
      expect(woken.lobbyAt).toBe(lobbyAt);
      expect(woken.alarm).toBeGreaterThan(Date.now());
      // Even an alarm run now finds no lobby write due.
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect((await lobbyRow(code)).updated_at).toBe(written);
    } finally {
      await stub.end('host');
    }
  });

  it('a viewer the room closes counts as gone once', async () => {
    const { stub } = await openTestRoom('lobby-viewer-drop', 'universities', LISTED);
    const roles = () => runInDurableObject(stub, (instance, state) => state.getWebSockets().map((ws) => ws.deserializeAttachment()?.role));
    let alarms = null;
    try {
      const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket' } });
      const ws = res.webSocket;
      ws.accept({ allowHalfOpen: true }); // it answers the close frame only below
      ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
      await waitFor(async () => (await roles()).includes('viewer'));
      // From here every setAlarm comes from the viewer leaving (#viewersChanged).
      await runInDurableObject(stub, (instance, state) => {
        alarms = vi.spyOn(state.storage, 'setAlarm');
      });
      ws.send(JSON.stringify({ type: 'cmd', id: 'c1', action: 'guess', text: '臺大' }));
      await waitFor(() => alarms.mock.calls.length > 0);
      ws.close(1000, 'bye');
      // The socket leaves the list once webSocketClose has finished.
      await waitFor(async () => (await roles()).length === 0);
      expect(alarms.mock.calls).toHaveLength(1);
    } finally {
      alarms?.mockRestore();
      await stub.end('host');
    }
  });

  it('an end during a lobby write leaves no row behind', async () => {
    const { stub, code } = await openTestRoom('lobby-end-race', 'universities', LISTED);
    try {
      await runInDurableObject(stub, async (instance) => {
        let atGate;
        const reached = new Promise((resolve) => {
          atGate = resolve;
        });
        let openGate;
        const gate = new Promise((resolve) => {
          openGate = resolve;
        });
        let deleting;
        const deleteSent = new Promise((resolve) => {
          deleting = resolve;
        });
        const realEnv = instance.env;
        const db = {
          prepare(sql) {
            const statement = realEnv.DB.prepare(sql);
            if (sql.startsWith('DELETE FROM lobby_rooms')) deleting();
            if (!sql.startsWith('INSERT INTO lobby_rooms')) return statement;
            return {
              bind: (...args) => ({
                run: async () => {
                  atGate();
                  await gate;
                  return statement.bind(...args).run();
                },
              }),
            };
          },
          batch: (statements) => realEnv.DB.batch(statements),
        };
        instance.env = new Proxy(realEnv, { get: (target, key) => (key === 'DB' ? db : target[key]) });
        instance.lobbyAt = Date.now() - LOBBY_REFRESH_MS - 1000;
        instance.lobbyDirty = true;
        const writing = instance.alarm();
        // An alarm that writes no lobby row never reaches the gate; the checks below then fail.
        await Promise.race([reached, writing]);
        const ending = instance.end('host');
        // Give the end the time to take the row out; it must wait for the write instead.
        await Promise.race([deleteSent, new Promise((resolve) => setTimeout(resolve, 200))]);
        openGate();
        await writing;
        await ending;
      });
      expect((await stub.info()).open).toBe(false);
      expect(await lobbyRow(code)).toBeNull();
    } finally {
      await evictDurableObject(stub);
      await stub.end('host');
    }
  });
});

describe('room checks', () => {
  /** An open room whose env has a token and a recording GATEWAY namespace, as in gateway.test.js. */
  async function wiredRoom(channelId, registerError = null) {
    const guildId = '1000000000000000030';
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host-1', now: Date.now() });
    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    const calls = [];
    let failing = false;
    await runInDurableObject(stub, (instance) => {
      const GATEWAY = {
        getByName: (gatewayName) => ({
          register: async (g, c) => {
            calls.push([gatewayName, 'register', g, c]);
            if (failing) throw registerError;
          },
          unregister: async (g, c) => calls.push([gatewayName, 'unregister', g, c]),
        }),
      };
      instance.env = Object.create(instance.env, { DISCORD_TOKEN: { value: 'test-token' }, GATEWAY: { value: GATEWAY } });
    });
    await stub.open({ code, guildId, channelId, hostUserId: 'host-1', game: 'universities', now: Date.now() });
    calls.length = 0;
    failing = registerError !== null;
    return { stub, calls, guildId, channelId };
  }

  // Make the room's check due and run its alarm; returns the stored check time and the next alarm.
  async function checkNow(stub) {
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.checkedAt = Date.now() - RECONCILE_MS - 60 * 1000;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    const before = Date.now();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const after = await runInDurableObject(stub, async (instance, state) => ({
      checkedAt: state.storage.kv.get('meta').checkedAt,
      alarm: await state.storage.getAlarm(),
    }));
    return { before, ...after };
  }

  it('an open room registers its channel again', async () => {
    const { stub, calls, guildId, channelId } = await wiredRoom('2000000000000000030');
    const { before, checkedAt, alarm } = await checkNow(stub);
    expect(calls).toEqual([['gateway:0', 'register', guildId, channelId]]);
    expect((await stub.info()).open).toBe(true);
    expect(checkedAt).toBeGreaterThanOrEqual(before);
    expect(alarm).toBe(checkedAt + RECONCILE_MS);
  });

  it('a check that cannot reach the gateway keeps the room open and waits for the next one', async () => {
    const { stub, calls } = await wiredRoom('2000000000000000031', new Error('gateway down'));
    const { before, checkedAt, alarm } = await checkNow(stub);
    expect(calls.map(([, method]) => method)).toEqual(['register']);
    expect((await stub.info()).open).toBe(true);
    expect(checkedAt).toBeGreaterThanOrEqual(before);
    expect(alarm).toBe(checkedAt + RECONCILE_MS);
  });
});

describe('connection limits', () => {
  const KEY = 'aaaa000011112222';
  const asClient = (key) => ({ 'X-Quiz-Client': key });
  const attachments = (stub) =>
    runInDurableObject(stub, (instance, state) => state.getWebSockets().map((ws) => ws.deserializeAttachment()));
  const readyStates = (stub) =>
    runInDurableObject(stub, (instance, state) => state.getWebSockets().map((ws) => ws.readyState));
  const alarmOf = (stub) => runInDurableObject(stub, (instance, state) => state.storage.getAlarm());
  const reasonOf = async (client) => {
    const { code, reason } = await closed(client);
    return [code, reason];
  };

  /** Give a room a counter of its own, so connections left open by other tests do not count. */
  async function ownCounter(stub, name) {
    await runInDurableObject(stub, (instance) => {
      const CONNECTIONS = { getByName: () => env.CONNECTIONS.getByName(name) };
      instance.env = Object.create(instance.env, { CONNECTIONS: { value: CONNECTIONS } });
    });
    return env.CONNECTIONS.getByName(name);
  }

  /** Swap the room's counter for one that records every call; answers maps a method to its reply. */
  async function recordingCounter(stub, answers = {}) {
    const calls = [];
    await runInDurableObject(stub, (instance) => {
      const method = (name) => async (...args) => {
        calls.push([name, ...args]);
        return typeof answers[name] === 'function' ? answers[name]() : answers[name];
      };
      const counter = { admit: method('admit'), release: method('release'), dropRoom: method('dropRoom') };
      instance.env = Object.create(instance.env, { CONNECTIONS: { value: { getByName: () => counter } } });
    });
    return calls;
  }

  /** Make every connection that has not said hello 11 seconds old. */
  const ageSockets = (stub) =>
    runInDurableObject(stub, (instance, state) => {
      for (const ws of state.getWebSockets()) {
        ws.serializeAttachment({ ...ws.deserializeAttachment(), at: Date.now() - 11_000 });
      }
    });

  it('a connection carries its client key and keeps it after hello', async () => {
    const { stub } = await openTestRoom('client-key');
    const before = Date.now();
    const viewer = await connect(stub, asClient(KEY));
    const [pending] = await attachments(stub);
    expect(pending).toEqual({ role: 'pending', key: KEY, at: expect.any(Number), id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(pending.at).toBeGreaterThanOrEqual(before);
    await hello(viewer, 'viewer');
    expect(await attachments(stub)).toEqual([{ ...pending, role: 'viewer', resyncAt: 0 }]);

    await connect(stub); // no key
    await connect(stub, asClient(KEY));
    expect(await stub.connectionCounts()).toEqual({ [KEY]: 2, '': 1 });
    viewer.ws.close(1000, 'bye');
    await closed(viewer);
    expect(await stub.connectionCounts()).toEqual({ [KEY]: 1, '': 1 });
    await stub.end('host');
    expect(await stub.connectionCounts()).toEqual({});
  });

  it('a socket that never says hello is closed', async () => {
    const { stub } = await openTestRoom('no-hello');
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    const before = Date.now();
    const silent = await connect(stub);
    const alarm = await alarmOf(stub);
    expect(alarm).toBeGreaterThanOrEqual(before + HELLO_TIMEOUT_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + HELLO_TIMEOUT_MS);

    await ageSockets(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await reasonOf(silent)).toEqual([1008, 'hello timeout']);
    // The viewer is as old, but said hello.
    expect(viewer.closed).toBeNull();
    expect((await stub.info()).viewers).toBe(1);
    expect(await alarmOf(stub)).toBeGreaterThan(Date.now() + HELLO_TIMEOUT_MS);
    await stub.end('host');
  });

  it('a hello deadline is not missed after an eviction', async () => {
    const { stub } = await openTestRoom('no-hello-evicted');
    const silent = await connect(stub, asClient(KEY));
    await evictDurableObject(stub);
    expect(await stub.connectionCounts()).toEqual({ [KEY]: 1 });
    await ageSockets(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await reasonOf(silent)).toEqual([1008, 'hello timeout']);
    await stub.end('host');
  });

  it('a socket that ignores its close frame is treated as gone', async () => {
    const { stub, hostSecret } = await openTestRoom('ignores-close');
    const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', ...asClient(KEY) } });
    const ws = res.webSocket;
    ws.accept({ allowHalfOpen: true }); // it never answers the close frame
    await ageSockets(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await readyStates(stub)).toEqual([WebSocket.CLOSING]);
    expect(await stub.connectionCounts()).toEqual({});
    // Its passed deadline does not bring the alarm back at once, and what it still sends is dropped.
    expect(await alarmOf(stub)).toBeGreaterThan(Date.now() + HELLO_TIMEOUT_MS);
    ws.send(JSON.stringify({ type: 'hello', role: 'host', token: hostSecret }));
    ws.send(JSON.stringify({ type: 'cmd', id: 'c1', action: 'guess', text: '臺大' }));
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    expect((await stub.info()).found.universities).toBe(0);
    expect((await attachments(stub)).map((a) => a.role).sort()).toEqual(['closed', 'viewer']);
    await stub.end('host');
  });

  it('sockets that ignore their close frame do not keep a room full', async () => {
    const { stub } = await openTestRoom('room-full');
    const upgrade = { headers: { Upgrade: 'websocket' } };
    const silent = await Promise.all(Array.from({ length: MAX_VIEWERS_PER_ROOM }, () => stub.fetch('https://room/ws', upgrade)));
    for (const { webSocket } of silent) webSocket.accept({ allowHalfOpen: true });
    expect(await reasonOf(await connect(stub))).toEqual([4001, 'room is full']);
    await ageSockets(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    await stub.end('host');
  });

  it('a flooding connection is closed', async () => {
    const { stub } = await openTestRoom('flood');
    let counted = 0;
    await runInDurableObject(stub, (instance) => {
      const { allow } = instance.messageLimiter;
      instance.messageLimiter.allow = (...args) => {
        counted += 1;
        return allow(...args);
      };
    });
    const other = await connect(stub);
    await hello(other, 'viewer');
    counted = 0;
    const viewer = await connect(stub);
    await hello(viewer, 'viewer');
    for (let i = 0; i < CLIENT_MESSAGE_LIMIT - 1; i += 1) send(viewer, { type: 'resync' });
    await waitFor(() => counted === CLIENT_MESSAGE_LIMIT);
    expect((await stub.info()).viewers).toBe(2);
    expect(viewer.closed).toBeNull();
    send(viewer, { type: 'resync' });
    expect(await reasonOf(viewer)).toEqual([1008, 'too many messages']);
    expect(other.closed).toBeNull();
    await stub.end('host');
  });

  it('a host may send more messages than a viewer before it is closed', async () => {
    const { stub, hostSecret } = await openTestRoom('host-flood');
    try {
      const host = await connect(stub);
      await hello(host, 'host', hostSecret);
      for (let i = 0; i < HOST_MESSAGE_LIMIT - 1; i += 1) send(host, { type: 'resync' });
      // Not the exact text the runtime answers by itself, so the room counts it.
      host.ws.send('{ "type": "ping" }');
      await nextMessage(host, (m) => m.type === 'pong');
      expect(host.closed).toBeNull();
      send(host, { type: 'resync' });
      expect(await reasonOf(host)).toEqual([1008, 'too many messages']);
    } finally {
      await stub.end('host');
    }
  });

  it('a connection the room closes is released at once', async () => {
    const { stub, guildId, channelId } = await openTestRoom('closed-by-room');
    try {
      const calls = await recordingCounter(stub, { admit: 'ok' });
      const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', ...asClient(KEY) } });
      const ws = res.webSocket;
      ws.accept({ allowHalfOpen: true }); // it answers the close frame only below
      ws.send('not json');
      const name = roomName(guildId, channelId);
      await waitFor(() => calls.length === 2);
      expect(calls).toEqual([['admit', name, KEY], ['release', name, KEY]]);
      ws.close(1000, 'bye');
      await waitFor(async () => (await attachments(stub)).length === 0);
      expect(calls).toHaveLength(2);
    } finally {
      await stub.end('host');
    }
  });

  it('a connection the room closed is released once, even if the room was evicted before the close', async () => {
    const { stub, guildId, channelId } = await openTestRoom('closed-by-room-evicted');
    try {
      const calls = await recordingCounter(stub, { admit: 'ok' });
      const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', ...asClient(KEY) } });
      const ws = res.webSocket;
      ws.accept({ allowHalfOpen: true }); // it answers the close frame only below
      ws.send('not json');
      const name = roomName(guildId, channelId);
      await waitFor(() => calls.length === 2);
      expect(calls).toEqual([['admit', name, KEY], ['release', name, KEY]]);
      // A new instance has none of the releases the last one kept in memory.
      await evictDurableObject(stub);
      const after = await recordingCounter(stub);
      ws.close(1000, 'bye');
      await waitFor(async () => (await attachments(stub)).length === 0);
      expect(after).toEqual([]);
    } finally {
      await stub.end('host');
    }
  });

  it('connections that never said hello are closed and released together', async () => {
    const { stub, guildId, channelId } = await openTestRoom('hello-timeouts');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let releases = 0;
      const waiting = [];
      const calls = await recordingCounter(stub, {
        admit: 'ok',
        // The first release hangs until the test lets it go and the second fails; the rest answer at once.
        release: () => {
          releases += 1;
          if (releases === 1) {
            return new Promise((resolve) => {
              waiting.push(resolve);
            });
          }
          if (releases === 2) throw new Error('counter is down');
          return undefined;
        },
      });
      const keys = ['aaaa000011110001', 'aaaa000011110002', 'aaaa000011110003'];
      const silent = [];
      for (const key of keys) silent.push(await connect(stub, asClient(key)));
      await ageSockets(stub);
      const alarm = runDurableObjectAlarm(stub);
      await waitFor(() => releases === keys.length);
      for (const client of silent) expect(await reasonOf(client)).toEqual([1008, 'hello timeout']);
      await runInDurableObject(stub, () => waiting.forEach((resolve) => resolve()));
      expect(await alarm).toBe(true);
      const name = roomName(guildId, channelId);
      expect(calls.filter(([method]) => method === 'release').sort()).toEqual(keys.map((key) => ['release', name, key]));
      const logged = errors.mock.calls.map((args) => args.join(' ')).filter((line) => line.includes('connection counter'));
      expect(logged).toEqual(['[room] connection counter release failed counter is down']);
      // The rest of the alarm ran too: the next one is set, past every hello deadline.
      expect(await alarmOf(stub)).toBeGreaterThan(Date.now() + HELLO_TIMEOUT_MS);
    } finally {
      errors.mockRestore();
      await stub.end('host');
    }
  });

  it('a refused connection is logged with its close code, never its key', async () => {
    const { stub } = await openTestRoom('refusal-log');
    try {
      await recordingCounter(stub, { admit: 'ip' });
      const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        expect(await reasonOf(await connect(stub, asClient(KEY)))).toEqual([4029, 'too many connections']);
        expect(logs.mock.calls.map((args) => args.join(' '))).toEqual(['[room] refused a connection with 4029 (too many connections)']);
      } finally {
        logs.mockRestore();
      }
    } finally {
      await stub.end('host');
    }
  });

  it('the alarm forgets the connections that are gone', async () => {
    const { stub } = await openTestRoom('forget-gone');
    try {
      const gone = await connect(stub, asClient(KEY));
      await hello(gone, 'viewer');
      send(gone, { type: 'resync' });
      gone.ws.close(1000, 'bye');
      await closed(gone);
      await waitFor(async () => (await attachments(stub)).length === 0);
      expect(await runInDurableObject(stub, (instance) => instance.released.size)).toBe(1);
      const pruned = [];
      await runInDurableObject(stub, (instance) => {
        for (const name of ['messageLimiter', 'hostMessageLimiter']) {
          const limiter = instance[name];
          if (limiter === undefined) continue;
          const real = limiter.prune;
          limiter.prune = (now) => {
            pruned.push(name);
            return real(now);
          };
        }
      });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(pruned.sort()).toEqual(['hostMessageLimiter', 'messageLimiter']);
      expect(await runInDurableObject(stub, (instance) => instance.released.size)).toBe(0);
    } finally {
      await stub.end('host');
    }
  });

  it('a pending socket whose close fails does not bring the alarm back at once', async () => {
    const { stub } = await openTestRoom('close-fails');
    try {
      await connect(stub, asClient(KEY));
      await ageSockets(stub);
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      let attempts = 0;
      let restore = null;
      await runInDurableObject(stub, () => {
        const close = WebSocket.prototype.close;
        WebSocket.prototype.close = function failingClose() {
          attempts += 1;
          throw new Error('close failed');
        };
        restore = () => {
          WebSocket.prototype.close = close;
        };
      });
      try {
        expect(await runDurableObjectAlarm(stub)).toBe(true);
        // An alarm set to the passed deadline would run again at once and try again.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(attempts).toBe(1);
        expect(await readyStates(stub)).toEqual([WebSocket.OPEN]);
        expect(await alarmOf(stub)).toBeGreaterThan(Date.now() + HELLO_TIMEOUT_MS);
        // Released when the room closed it, so the next sync does not count it either.
        expect(await stub.connectionCounts()).toEqual({});
      } finally {
        await runInDurableObject(stub, () => restore());
        errors.mockRestore();
      }
    } finally {
      await stub.end('host');
    }
  });

  it("the counter's verdict closes the socket", async () => {
    const { stub, guildId, channelId } = await openTestRoom('verdict');
    const counter = env.CONNECTIONS.getByName('connections');
    const setLimits = (changes) =>
      runInDurableObject(counter, (instance) => {
        const before = instance.limits;
        instance.limits = { ...before, ...changes };
        return before;
      });
    const counted = () =>
      runInDurableObject(counter, (instance) => Object.fromEntries(instance.counts.get(roomName(guildId, channelId)) ?? []));
    // No early sync: one in the middle could miss the viewer below, admitted but not accepted yet.
    const limits = await setLimits({ perIp: 0, earlySyncMs: Infinity });
    try {
      expect(await reasonOf(await connect(stub, asClient(KEY)))).toEqual([4029, 'too many connections']);
      await setLimits({ ...limits, total: 0 });
      expect(await reasonOf(await connect(stub, asClient(KEY)))).toEqual([4001, 'service is full']);
    } finally {
      await setLimits(limits);
    }
    expect(await counted()).toEqual({});
    const viewer = await connect(stub, asClient(KEY));
    await hello(viewer, 'viewer');
    expect(await counted()).toEqual({ [KEY]: 1 });
    await stub.end('host');
    expect(await counted()).toEqual({});
  });

  it('every accepted connection is released once, refused ones never', async () => {
    const { stub, guildId, channelId } = await openTestRoom('release');
    const answers = { admit: 'ok' };
    const calls = await recordingCounter(stub, answers);
    const name = roomName(guildId, channelId);
    const left = await connect(stub, asClient(KEY));
    left.ws.close(1000, 'bye');
    await closed(left);
    await waitFor(() => calls.length === 2);
    expect(calls.splice(0)).toEqual([['admit', name, KEY], ['release', name, KEY]]);

    // An error followed by a close of the same socket.
    await connect(stub);
    await runInDurableObject(stub, async (instance, state) => {
      const [ws] = state.getWebSockets();
      await instance.webSocketError(ws, new Error('connection reset'));
      await instance.webSocketClose(ws);
    });
    expect(calls.splice(0)).toEqual([['admit', name, null], ['release', name, null]]);

    for (const verdict of ['ip', 'site']) {
      answers.admit = verdict;
      await closed(await connect(stub, asClient(KEY)));
    }
    expect(calls.splice(0)).toEqual([['admit', name, KEY], ['admit', name, KEY]]);

    // The end drops the whole room instead of releasing each connection.
    answers.admit = 'ok';
    const viewer = await connect(stub, asClient(KEY));
    await hello(viewer, 'viewer');
    await stub.end('host');
    await closed(viewer);
    await waitFor(async () => (await attachments(stub)).length === 0);
    await closed(await connect(stub, asClient(KEY))); // refused with 4004 before the counter is asked
    expect(calls).toEqual([['admit', name, KEY], ['dropRoom', name]]);
  });

  it('a connection released after an eviction keeps its key', async () => {
    const { stub, guildId, channelId } = await openTestRoom('release-evicted');
    const viewer = await connect(stub, asClient(KEY));
    await hello(viewer, 'viewer');
    await evictDurableObject(stub);
    const calls = await recordingCounter(stub);
    viewer.ws.close(1000, 'bye');
    await closed(viewer);
    await waitFor(() => calls.length > 0);
    expect(calls).toEqual([['release', roomName(guildId, channelId), KEY]]);
    await stub.end('host');
  });

  it('browsers that left are gone at once, however slow the counter is', async () => {
    const { stub, hostSecret, guildId, channelId } = await openTestRoom('slow-release');
    const waiting = [];
    const calls = await recordingCounter(stub, {
      admit: 'ok',
      release: () => new Promise((resolve) => {
        waiting.push(resolve);
      }),
    });
    const host = await connect(stub, asClient(KEY));
    await hello(host, 'host', hostSecret);
    const viewer = await connect(stub, asClient(KEY));
    await hello(viewer, 'viewer');
    const stays = await connect(stub, asClient(KEY));
    await hello(stays, 'viewer');
    // Per the workerd source, getWebSockets() lists a socket until its webSocketClose has finished.
    // The runtime of these tests drops it before that, so keep the list as it is now.
    await runInDurableObject(stub, (instance, state) => {
      const listed = state.getWebSockets();
      state.getWebSockets = () => listed;
    });
    for (const client of [host, viewer]) {
      client.ws.close(1000, 'bye');
      await closed(client);
    }
    await waitFor(() => waiting.length === 2);
    expect(await attachments(stub)).toHaveLength(3);

    const errors = vi.spyOn(console, 'error');
    try {
      const { viewers } = await stub.info();
      await stub.hostCommand({ action: 'guess', text: '臺大' });
      await nextMessage(stays, (m) => m.type === 'event' && m.kind === 'found');
      expect({ viewers, logged: errors.mock.calls.map(String) }).toEqual({ viewers: 1, logged: [] });
      await stub.rotateHostSecret();
      await stub.end('host');
      expect((await closed(stays)).code).toBe(4004);
      expect(errors.mock.calls).toEqual([]);
    } finally {
      errors.mockRestore();
      await runInDurableObject(stub, (instance, state) => {
        waiting.forEach((resolve) => resolve());
        delete state.getWebSockets;
      });
    }
    await waitFor(async () => (await attachments(stub)).length === 0);
    const name = roomName(guildId, channelId);
    expect(calls.filter(([method]) => method !== 'admit')).toEqual([
      ['release', name, KEY], ['release', name, KEY], ['dropRoom', name],
    ]);
  });

  it('a flooding viewer who ignores the close frame gets no more events', async () => {
    const { stub } = await openTestRoom('flood-ignored');
    const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', ...asClient(KEY) } });
    const ws = res.webSocket;
    ws.accept({ allowHalfOpen: true }); // it never answers the close frame
    ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
    for (let i = 0; i < CLIENT_MESSAGE_LIMIT; i += 1) ws.send(JSON.stringify({ type: 'resync' }));
    await waitFor(async () => (await readyStates(stub))[0] === WebSocket.CLOSING);
    // The room closed it, so it no longer counts as a viewer, whatever the browser does later.
    expect((await attachments(stub))[0].role).toBe('closed');

    const errors = vi.spyOn(console, 'error');
    try {
      const { viewers } = await stub.info();
      await stub.hostCommand({ action: 'guess', text: '臺大' });
      expect({ viewers, logged: errors.mock.calls.map(String) }).toEqual({ viewers: 0, logged: [] });
    } finally {
      errors.mockRestore();
    }
    await stub.end('host');
  });

  it('a close that arrives after the room ended and was evicted releases nothing', async () => {
    const { stub } = await openTestRoom('release-ended');
    const res = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket', ...asClient(KEY) } });
    res.webSocket.accept({ allowHalfOpen: true }); // it answers the close frame only below
    await stub.end('host');
    await evictDurableObject(stub);
    const calls = await recordingCounter(stub);
    expect(await attachments(stub)).toHaveLength(1);
    res.webSocket.close(1000, 'bye');
    await waitFor(async () => (await attachments(stub)).length === 0);
    expect(calls).toEqual([]);
  });

  it('a room that ends while a connection is being admitted gives the count back', async () => {
    const { stub, guildId, channelId } = await openTestRoom('admit-race');
    let admit = null;
    const calls = await recordingCounter(stub, {
      admit: () => new Promise((resolve) => {
        admit = () => resolve('ok');
      }),
    });
    const connecting = connect(stub, asClient(KEY));
    await waitFor(() => admit !== null);
    await stub.end('host');
    await runInDurableObject(stub, () => admit());
    expect((await closed(await connecting)).code).toBe(4004);
    const name = roomName(guildId, channelId);
    expect(calls).toEqual([['admit', name, KEY], ['dropRoom', name], ['release', name, KEY]]);
  });

  it('a counter that fails keeps nobody out', async () => {
    const { stub } = await openTestRoom('counter-down');
    const fail = () => {
      throw new Error('counter is down');
    };
    await recordingCounter(stub, { admit: fail, release: fail, dropRoom: fail });
    const viewer = await connect(stub, asClient(KEY));
    await hello(viewer, 'viewer');
    const other = await connect(stub, asClient(KEY));
    other.ws.close(1000, 'bye');
    expect((await closed(other)).code).toBe(1000);
    await stub.end('host');
    expect((await closed(viewer)).code).toBe(4004);
    expect((await stub.info()).ending).toBe(false);
  });

  it('ending a room drops its count', async () => {
    const { stub } = await openTestRoom('count-dropped');
    const counter = await ownCounter(stub, 'count-dropped');
    const viewer = await connect(stub, asClient(KEY));
    await hello(viewer, 'viewer');
    await connect(stub);
    expect(await counter.status()).toEqual({ total: 2, rooms: 1 });
    await stub.end('host');
    expect((await counter.status()).total).toBe(0);
    // The closes of its sockets that arrive later do not release anything again.
    await closed(viewer);
    await waitFor(async () => (await attachments(stub)).length === 0);
    expect(await counter.status()).toEqual({ total: 0, rooms: 0 });
  });
});
