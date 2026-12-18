import { env } from 'cloudflare:workers';
import {
  createExecutionContext,
  createScheduledController,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../../worker/index.js';
import { devRecorder } from '../../worker/discord.js';
import { settingsCommand } from '../../worker/guildcommands.js';
import { getGuildSettings } from '../../worker/guilds.js';
import { LOBBY_REFRESH_MS } from '../../worker/limits.js';
import { cachedLobby, listLobbyRooms, resetLobbyCache } from '../../worker/lobby.js';
import { roomName } from '../../worker/registry.js';
import { applySchema } from './helpers.js';
import { ORIGIN, command, interact, setupInteractions } from './interact.js';

const MANAGE_SERVER = '32';
const LOBBY_LINE = 'This room is listed in the public lobby, so your nickname will appear on a public web page.';
const LOBBY_OFF = 'Rooms in this server are no longer listed in the lobby.';
const LOBBY_LINGERS = 'A running room may stay listed for a few minutes.';

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
});
beforeEach(() => {
  devRecorder.clear();
  resetLobbyCache();
});

const get = (path) => worker.fetch(new Request(ORIGIN + path), env, { waitUntil() {}, passThroughOnException() {} });
const lobbyJson = async () => (await get('/api/lobby')).json();
const nameIs = (name) => devRecorder.respondWith('getGuild', async () => ({ ok: true, status: 200, data: { name } }));
const lobbyCommand = (guildId, enabled) =>
  command('settings', {
    guildId,
    channelId: 'c-settings',
    permissions: MANAGE_SERVER,
    options: [{ type: 1, name: 'lobby', options: [{ type: 5, name: 'enabled', value: enabled }] }],
  });
const lobbyRow = (code) => env.DB.prepare('SELECT * FROM lobby_rooms WHERE code = ?').bind(code).first();
const listedCodes = async () => (await listLobbyRooms(env.DB, Date.now())).map((room) => room.code);

/** Turn the server's lobby on with /settings, Discord giving the server's name. */
async function lobbyOn(guildId, name) {
  nameIs(name);
  const json = await (await interact(lobbyCommand(guildId, true))).json();
  expect(json.data.content).toMatch(/^Rooms opened from now on are listed in the public lobby/);
}

/** /start in the channel; returns the room's code, its Durable Object and the opening post. */
async function start(guildId, channelId) {
  await interact(command('start', { guildId, channelId }));
  const code = await env.DB
    .prepare('SELECT code FROM rooms WHERE guild_id = ? AND channel_id = ? AND ended_at IS NULL')
    .bind(guildId, channelId)
    .first('code');
  expect(code).toMatch(/^[a-z0-9]{10}$/);
  const post = devRecorder.calls.findLast((c) => c.method === 'postMessage' && c.args[0] === channelId).args[1];
  return { code, post, stub: env.ROOM.getByName(roomName(guildId, channelId)) };
}

/** Answer one question in the room, then run its alarm once its next lobby write is due. */
async function answerAndRefresh(stub, guildId, channelId) {
  const answer = { messageId: crypto.randomUUID(), guildId, channelId, authorId: 'player-1', name: 'pat', content: '臺大' };
  expect((await stub.chatMessage(answer)).statuses).toEqual(['correct']);
  await runInDurableObject(stub, (instance) => {
    instance.lobbyAt = Date.now() - LOBBY_REFRESH_MS - 1000;
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}

describe('the public lobby', () => {
  it('a lobby room is listed without ids', async () => {
    const guildId = '1000000000000000401';
    const channelId = '2000000000000000401';
    await lobbyOn(guildId, 'Old Name');
    // /start reads the server's name again.
    nameIs('Quiz Club');
    const { code, post } = await start(guildId, channelId);
    expect(post.split('\n').at(-1)).toBe(LOBBY_LINE);
    expect(await getGuildSettings(env.DB, guildId)).toMatchObject({ lobby: true, guildName: 'Quiz Club' });

    const res = await get('/api/lobby');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    expect(JSON.parse(text).rooms).toContainEqual({
      guildName: 'Quiz Club',
      game: 'universities',
      gameTitle: '全台大專校院',
      found: 0,
      total: 139,
      viewers: 0,
      createdAt: expect.any(Number),
      url: `/r/${code}`,
    });
    for (const id of [guildId, channelId]) expect(text).not.toContain(id);
  });

  it('the stored server name is used when Discord cannot be read', async () => {
    const guildId = 'g-lobby-stored-name';
    await lobbyOn(guildId, 'Stored Name');
    devRecorder.respondWith('getGuild', async () => ({ ok: false, status: 500 }));
    const { code, post } = await start(guildId, 'c-lobby-stored-name');
    expect(post).toContain(LOBBY_LINE);
    expect(await lobbyRow(code)).toMatchObject({ guild_name: 'Stored Name' });
    expect(await listedCodes()).toContain(code);
  });

  it('servers without the lobby are not listed', async () => {
    const guildId = 'g-lobby-none';
    const channelId = 'c-lobby-none';
    const { code, post, stub } = await start(guildId, channelId);
    expect(post).not.toContain(LOBBY_LINE);
    expect(devRecorder.calls.filter((c) => c.method === 'getGuild')).toEqual([]);
    expect(await lobbyRow(code)).toBeNull();

    // Turning the lobby on does not add the rooms already open: their opening post did not say so.
    await lobbyOn(guildId, 'Late Server');
    await answerAndRefresh(stub, guildId, channelId);
    expect(await lobbyRow(code)).toBeNull();
    expect((await lobbyJson()).rooms.map((room) => room.url)).not.toContain(`/r/${code}`);
  });

  it('blocked servers never reach the lobby', async () => {
    const guildId = 'g-lobby-blocked';
    await lobbyOn(guildId, 'Blocked Server');
    const listed = await start(guildId, 'c-lobby-blocked-1');
    expect(await listedCodes()).toContain(listed.code);

    // Blocked from the lobby only (no_start = 0): the room stays open but leaves the lobby at once,
    // also after its next lobby write.
    await env.DB.prepare('INSERT INTO blocked_guilds (guild_id, no_start, created_at) VALUES (?, 0, ?)').bind(guildId, 1).run();
    expect(await listedCodes()).not.toContain(listed.code);
    await answerAndRefresh(listed.stub, guildId, 'c-lobby-blocked-1');
    expect(await listedCodes()).not.toContain(listed.code);

    // A room opened while blocked is not listed, and its opening post says nothing about the lobby.
    devRecorder.clear();
    nameIs('Blocked Server');
    const later = await start(guildId, 'c-lobby-blocked-2');
    expect(later.post).not.toContain(LOBBY_LINE);
    expect(devRecorder.calls.filter((c) => c.method === 'getGuild')).toEqual([]);
    expect(await lobbyRow(later.code)).toBeNull();

    const urls = (await lobbyJson()).rooms.map((room) => room.url);
    for (const { code } of [listed, later]) expect(urls).not.toContain(`/r/${code}`);
  });

  it('turning the lobby off hides open rooms for good', async () => {
    const guildId = 'g-lobby-off';
    const channelId = 'c-lobby-off';
    await lobbyOn(guildId, 'Off Server');
    const { code, stub } = await start(guildId, channelId);
    expect(await listedCodes()).toContain(code);

    const json = await (await interact(lobbyCommand(guildId, false))).json();
    expect(json.data.content).toBe(LOBBY_OFF);
    expect(await listedCodes()).not.toContain(code);

    await answerAndRefresh(stub, guildId, channelId);
    expect((await stub.info()).found.universities).toBe(1);
    expect(await listedCodes()).not.toContain(code);
    // The room was told and writes no row any more.
    expect(await lobbyRow(code)).toBeNull();
  });

  it('a room that was not told is hidden once the lobby is off', async () => {
    const guildId = 'g-lobby-untold';
    const channelId = 'c-lobby-untold';
    await lobbyOn(guildId, 'Untold Server');
    const { code, stub } = await start(guildId, channelId);
    expect(await listedCodes()).toContain(code);

    const unreachable = async () => {
      throw new Error('room is unreachable');
    };
    const failing = { ...env, ROOM: { getByName: () => ({ setLobby: unreachable }) } };
    const res = await settingsCommand({ env: failing, interaction: lobbyCommand(guildId, false), memberBits: 32n, origin: ORIGIN });
    expect((await res.json()).data.content).toBe(`${LOBBY_OFF} ${LOBBY_LINGERS}`);
    expect(await listedCodes()).not.toContain(code);

    // The room still takes itself for listed and writes its row again, which stays hidden.
    await answerAndRefresh(stub, guildId, channelId);
    expect(await lobbyRow(code)).toMatchObject({ found: 1 });
    expect(await listedCodes()).not.toContain(code);
    expect((await lobbyJson()).rooms.map((room) => room.url)).not.toContain(`/r/${code}`);
  });

  it('an ended room leaves the lobby', async () => {
    const guildId = 'g-lobby-end';
    const channelId = 'c-lobby-end';
    await lobbyOn(guildId, 'End Server');
    const { code } = await start(guildId, channelId);
    expect(await listedCodes()).toContain(code);

    await interact(command('end', { guildId, channelId }));
    expect(devRecorder.calls.filter((c) => c.method === 'editOriginal').at(-1).args[1].content).toBe('Room ended.');
    expect(await listedCodes()).not.toContain(code);
    expect(await lobbyRow(code)).toBeNull();
  });

  it('a row that stopped updating is hidden', async () => {
    const guildId = 'g-lobby-stale';
    await lobbyOn(guildId, 'Stale Server');
    const { code } = await start(guildId, 'c-lobby-stale');
    const updatedAgo = (ms) => env.DB.prepare('UPDATE lobby_rooms SET updated_at = ? WHERE code = ?').bind(Date.now() - ms, code).run();

    await updatedAgo(4 * 60_000);
    expect(await listedCodes()).toContain(code);
    await updatedAgo(6 * 60_000);
    expect(await listedCodes()).not.toContain(code);
  });

  // Ruling P-B30: the daily purge deletes the rows no list shows; a room still open writes its row again.
  it('the daily purge deletes a row that stopped updating, and its open room writes it again', async () => {
    const guildId = 'g-lobby-purge';
    const channelId = 'c-lobby-purge';
    await lobbyOn(guildId, 'Purge Server');
    const { code, stub } = await start(guildId, channelId);
    const fresh = await start(guildId, 'c-lobby-purge-fresh');
    await env.DB.prepare('UPDATE lobby_rooms SET updated_at = ? WHERE code = ?').bind(Date.now() - 6 * 60_000, code).run();

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController(), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await lobbyRow(code)).toBeNull();
    expect(await lobbyRow(fresh.code)).not.toBeNull();

    await answerAndRefresh(stub, guildId, channelId);
    expect(await lobbyRow(code)).toMatchObject({ guild_id: guildId, found: 1 });
    expect(await listedCodes()).toContain(code);
  });

  it('the newest room is listed first', async () => {
    const guildId = 'g-lobby-order';
    await lobbyOn(guildId, 'Order Server');
    const first = await start(guildId, 'c-lobby-order-1');
    const second = await start(guildId, 'c-lobby-order-2');
    const createdAgo = (code, ms) => env.DB.prepare('UPDATE lobby_rooms SET created_at = ? WHERE code = ?').bind(Date.now() - ms, code).run();
    await createdAgo(first.code, 60_000);
    await createdAgo(second.code, 120_000);
    const codes = await listedCodes();
    expect(codes.indexOf(first.code)).toBeGreaterThanOrEqual(0);
    expect(codes.indexOf(first.code)).toBeLessThan(codes.indexOf(second.code));
  });
});

describe('the lobby cache', () => {
  it('the answer is cached for a short while', async () => {
    const guildId = 'g-lobby-cache';
    const channelId = 'c-lobby-cache';
    await lobbyOn(guildId, 'Cache Server');
    const { code } = await start(guildId, channelId);
    const first = await cachedLobby(env.DB, 1_000_000);
    expect(first.rooms.map((room) => room.url)).toContain(`/r/${code}`);
    await interact(command('end', { guildId, channelId }));
    expect(await cachedLobby(env.DB, 1_000_001)).toBe(first);
    const later = await cachedLobby(env.DB, Date.now());
    expect(later.rooms.map((room) => room.url)).not.toContain(`/r/${code}`);
  });

  it('a failed read is not cached', async () => {
    const broken = {
      prepare: () => {
        throw new Error('D1 is down');
      },
    };
    await expect(cachedLobby(broken, 6_000_000)).rejects.toThrow('D1 is down');
    expect((await cachedLobby(env.DB, 6_000_001)).rooms).toBeInstanceOf(Array);
  });

  it('a failed read answers 500', async () => {
    const broken = {
      prepare: () => {
        throw new Error('D1 is down');
      },
    };
    const res = await worker.fetch(new Request(`${ORIGIN}/api/lobby`), { ...env, DB: broken }, { waitUntil() {}, passThroughOnException() {} });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'The lobby could not be read.' });
  });
});
