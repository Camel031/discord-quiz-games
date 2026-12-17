import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { devRecorder } from '../../worker/discord.js';
import { ORPHAN_GRACE_MS } from '../../worker/limits.js';
import { roomName } from '../../worker/registry.js';
import { saveRoom } from '../../worker/roomstore.js';
import { applySchema } from './helpers.js';
import { command, interact, setupInteractions } from './interact.js';

const BOT_NO_REACTIONS = String(1024 + 2048 + 65536);

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
});
beforeEach(() => devRecorder.clear());

const calls = (method) => devRecorder.calls.filter((c) => c.method === method);
const edits = () => calls('editOriginal').map((c) => c.args[1].content);
const openRows = (guildId) =>
  env.DB.prepare('SELECT code, channel_id, ended_at FROM rooms WHERE guild_id = ?').bind(guildId).all().then((r) => r.results);
const endedAt = (code) => env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first('ended_at');

/** An open D1 row with no Room DO behind it, as left by a failed open; old enough to be reclaimed. */
async function insertOrphan(code, guildId, channelId, createdAt = Date.now() - 2 * ORPHAN_GRACE_MS) {
  await env.DB.prepare('INSERT INTO rooms (code, guild_id, channel_id, host_user_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(code, guildId, channelId, 'user-1', createdAt)
    .run();
}

/** Make the channel's Room DO look like an end that failed halfway: everyone was told, D1 still open. */
async function halfEnd(guildId, channelId) {
  const stub = env.ROOM.getByName(roomName(guildId, channelId));
  await runInDurableObject(stub, (instance, state) => {
    instance.meta = { ...instance.meta, endingAt: Date.now(), endReason: 'host' };
    instance.room = null;
    instance.summary = { games: [] };
    saveRoom(state.storage.kv, { meta: instance.meta, summary: instance.summary });
  });
}

describe('interactions endpoint', () => {
  it('bad signatures get 401', async () => {
    const body = JSON.stringify({ type: 1 });
    expect((await interact(null, { raw: body, signature: 'ab'.repeat(64) })).status).toBe(401);
    expect((await interact(null, { raw: body, signature: 'zz' })).status).toBe(401);
  });

  it('bad json after a valid signature gets 400, other methods 405', async () => {
    expect((await interact(null, { raw: 'not json' })).status).toBe(400);
    expect((await interact(null, { method: 'GET' })).status).toBe(405);
  });

  it('ping gets pong', async () => {
    const res = await interact({ type: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 1 });
  });

  it('commands need a server', async () => {
    const res = await interact(command('start'));
    expect(await res.json()).toMatchObject({ type: 4, data: { flags: 64, content: 'Use this command in a server channel.' } });
  });

  it('start needs manage channels', async () => {
    const res = await interact(command('start', { permissions: '0', guildId: 'g-perm', channelId: 'c-perm' }));
    const json = await res.json();
    expect(json.type).toBe(4);
    expect(json.data.flags).toBe(64);
    expect(json.data.content).toBe('You need the Manage Channels permission or the host role to host here.');
    expect(json.data.allowed_mentions).toEqual({ parse: [] });
  });

  it("start lists the bot's missing permissions", async () => {
    const res = await interact(command('start', { appPermissions: BOT_NO_REACTIONS, guildId: 'g-bot', channelId: 'c-bot' }));
    const json = await res.json();
    expect(json.type).toBe(4);
    expect(json.data.content).toBe('I am missing these permissions in this channel: Add Reactions');
  });

  it('start opens a room', async () => {
    const res = await interact(command('start', { guildId: 'g-open', channelId: 'c-open' }));
    const json = await res.json();
    expect(json).toMatchObject({ type: 5, data: { flags: 64 } });
    const [post] = calls('postMessage');
    expect(post.args[0]).toBe('c-open');
    expect(post.args[1]).toMatch(/^Quiz room open: .+\nWatch: https:\/\/quiz\.example\/r\/[a-z0-9]{10}\nType your answers in this channel\.$/);
    expect(post.args[1]).not.toContain('#host=');
    const [edit] = calls('editOriginal');
    expect(edit.args[0]).toMatch(/^token-/);
    expect(edit.args[1].content).toMatch(/^Host link \(keep it private\): https:\/\/quiz\.example\/r\/[a-z0-9]{10}#host=[A-Za-z0-9_-]{43}\nUse \/host to get a new link\.$/);
    const rows = await openRows('g-open');
    expect(rows).toHaveLength(1);
    expect(rows[0].ended_at).toBeNull();
  });

  it('a second start points to the open room', async () => {
    await interact(command('start', { guildId: 'g-twice', channelId: 'c-twice' }));
    devRecorder.clear();
    const res = await interact(command('start', { guildId: 'g-twice', channelId: 'c-twice' }));
    expect((await res.json()).type).toBe(5);
    expect(edits()[0]).toMatch(/^There is already a room in this channel: https:\/\/quiz\.example\/r\/[a-z0-9]{10}$/);
    expect(calls('postMessage')).toHaveLength(0);
  });

  it('start reports a full server', async () => {
    for (const c of ['a', 'b', 'c']) await interact(command('start', { guildId: 'g-full', channelId: `c-full-${c}` }));
    devRecorder.clear();
    await interact(command('start', { guildId: 'g-full', channelId: 'c-full-d' }));
    expect(edits()).toEqual(['This server already has 3 rooms running. End one with /end first.']);
  });

  it('a failed room open frees the channel and reports an error', async () => {
    const guildId = 'g-fail';
    const channelId = 'c-fail';
    // A room already open on the Durable Object makes the open call inside /start throw.
    await env.ROOM.getByName(roomName(guildId, channelId)).open({
      code: 'zzzzzzzzzz', guildId, channelId, hostUserId: 'x', game: 'universities', now: Date.now(),
    });
    const res = await interact(command('start', { guildId, channelId }));
    expect((await res.json()).type).toBe(5);
    expect(edits()).toEqual(['Something went wrong. Please try again.']);
    expect(calls('postMessage')).toHaveLength(0);
    const rows = await openRows(guildId);
    expect(rows).toHaveLength(1);
    expect(rows[0].ended_at).not.toBeNull();
  });

  it('host rotates the secret', async () => {
    const guildId = 'g-host';
    const channelId = 'c-host';
    await interact(command('start', { guildId, channelId }));
    const oldSecret = edits()[0].match(/#host=([A-Za-z0-9_-]{43})/)[1];
    devRecorder.clear();

    const res = await interact(command('host', { guildId, channelId }));
    expect(await res.json()).toMatchObject({ type: 5, data: { flags: 64 } });
    const text = edits()[0];
    expect(text).toMatch(/^New host link \(the old one stops working\): https:\/\/quiz\.example\/r\/[a-z0-9]{10}#host=/);
    expect(text).not.toContain(oldSecret);

    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    const upgrade = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket' } });
    const ws = upgrade.webSocket;
    const closed = new Promise((resolve) => ws.addEventListener('close', (e) => resolve(e.code)));
    ws.accept();
    ws.send(JSON.stringify({ type: 'hello', role: 'host', token: oldSecret }));
    expect(await closed).toBe(4003);
  });

  it('only managers or the room host may end, switch or rotate', async () => {
    const guildId = 'g-auth';
    const channelId = 'c-auth';
    await interact(command('start', { guildId, channelId, userId: 'owner' }));
    devRecorder.clear();
    await interact(command('end', { guildId, channelId, permissions: '0', userId: 'stranger' }));
    expect(edits()).toEqual(['You need the Manage Channels permission or the host role to host here.']);
    devRecorder.clear();
    await interact(command('game', { guildId, channelId, permissions: '0', userId: 'owner', options: [{ name: 'game', type: 3, value: 'livehouses' }] }));
    expect(edits()[0]).toMatch(/^Switched to /);
  });

  it('commands without a room say so', async () => {
    for (const name of ['end', 'host']) {
      devRecorder.clear();
      await interact(command(name, { guildId: 'g-none', channelId: 'c-none' }));
      expect(edits()).toEqual(['There is no room in this channel.']);
    }
  });

  it('game switches the game', async () => {
    const guildId = 'g-game';
    const channelId = 'c-game';
    await interact(command('start', { guildId, channelId }));
    devRecorder.clear();
    await interact(command('game', { guildId, channelId, options: [{ name: 'game', type: 3, value: 'festivals' }] }));
    expect(edits()[0]).toMatch(/^Switched to .+\.$/);
    expect((await env.ROOM.getByName(roomName(guildId, channelId)).info()).current).toBe('festivals');
  });

  it('end closes the room', async () => {
    const guildId = 'g-end';
    const channelId = 'c-end';
    await interact(command('start', { guildId, channelId }));
    devRecorder.clear();
    const res = await interact(command('end', { guildId, channelId }));
    expect((await res.json()).type).toBe(5);
    expect(edits()).toEqual(['Room ended.']);
    const rows = await openRows(guildId);
    expect(rows[0].ended_at).not.toBeNull();
    expect(calls('postMessage').some((c) => c.args[0] === channelId && c.args[1].startsWith('Room ended. Results:'))).toBe(true);
  });

  it('start reclaims a channel whose D1 row has no room behind it', async () => {
    const guildId = 'g-orphan-start';
    const channelId = 'c-orphan-start';
    await insertOrphan('orphanaaaa', guildId, channelId);
    await interact(command('start', { guildId, channelId }));
    expect(edits()[0]).toMatch(/^Host link \(keep it private\): https:\/\/quiz\.example\/r\/[a-z0-9]{10}#host=/);
    expect(calls('postMessage')).toHaveLength(1);
    expect(await endedAt('orphanaaaa')).not.toBeNull();
    const open = (await openRows(guildId)).filter((row) => row.ended_at === null);
    expect(open).toHaveLength(1);
    expect(open[0].code).not.toBe('orphanaaaa');
    expect(await env.ROOM.getByName(roomName(guildId, channelId)).info()).toMatchObject({ open: true, code: open[0].code });
  });

  it('start reclaims a row whose code is not the one the room was opened with', async () => {
    const guildId = 'g-orphan-old';
    const channelId = 'c-orphan-old';
    await interact(command('start', { guildId, channelId }));
    await interact(command('end', { guildId, channelId }));
    // The room ended cleanly; a later open failed and left this row behind.
    await insertOrphan('orphanbbbb', guildId, channelId);
    devRecorder.clear();
    await interact(command('start', { guildId, channelId }));
    expect(edits()[0]).toMatch(/^Host link /);
    expect(await endedAt('orphanbbbb')).not.toBeNull();
  });

  it('start leaves a fresh row alone, since its own start may still be opening the room', async () => {
    const guildId = 'g-orphan-fresh';
    const channelId = 'c-orphan-fresh';
    await insertOrphan('orphancccc', guildId, channelId, Date.now());
    await interact(command('start', { guildId, channelId }));
    expect(edits()).toEqual(['There is already a room in this channel: https://quiz.example/r/orphancccc']);
    expect(await endedAt('orphancccc')).toBeNull();
    expect(calls('postMessage')).toHaveLength(0);
  });

  it('start leaves a half-ended room to finish its own end', async () => {
    const guildId = 'g-half-start';
    const channelId = 'c-half-start';
    await interact(command('start', { guildId, channelId }));
    const [{ code }] = await openRows(guildId);
    await env.DB.prepare('UPDATE rooms SET created_at = ? WHERE code = ?').bind(Date.now() - 2 * ORPHAN_GRACE_MS, code).run();
    await halfEnd(guildId, channelId);
    devRecorder.clear();
    await interact(command('start', { guildId, channelId }));
    expect(edits()).toEqual([`There is already a room in this channel: https://quiz.example/r/${code}`]);
    expect(await endedAt(code)).toBeNull();

    // /end lets the room finish its end, which closes the row.
    devRecorder.clear();
    await interact(command('end', { guildId, channelId }));
    expect(edits()).toEqual(['Room ended.']);
    expect(await endedAt(code)).not.toBeNull();
  });

  it('end closes a D1 row that has no room behind it', async () => {
    const guildId = 'g-orphan-end';
    const channelId = 'c-orphan-end';
    await insertOrphan('orphandddd', guildId, channelId);
    await interact(command('end', { guildId, channelId }));
    expect(edits()).toEqual(['Room ended.']);
    expect(await endedAt('orphandddd')).not.toBeNull();
    expect(calls('postMessage')).toHaveLength(0);
  });

  it('end closes a stray row instead of repeating the last summary', async () => {
    const guildId = 'g-orphan-summary';
    const channelId = 'c-orphan-summary';
    await interact(command('start', { guildId, channelId }));
    await interact(command('end', { guildId, channelId }));
    await insertOrphan('orphaneeee', guildId, channelId);
    devRecorder.clear();
    await interact(command('end', { guildId, channelId }));
    expect(edits()).toEqual(['Room ended.']);
    expect(await endedAt('orphaneeee')).not.toBeNull();
    expect(calls('postMessage')).toHaveLength(0);
    // The channel is free again.
    devRecorder.clear();
    await interact(command('start', { guildId, channelId }));
    expect(edits()[0]).toMatch(/^Host link /);
  });

  it('rooms lists the open rooms', async () => {
    const guildId = 'g-list';
    await interact(command('rooms', { guildId, channelId: 'c-x' }));
    expect(edits()).toEqual(['No rooms are running in this server.']);
    await interact(command('start', { guildId, channelId: 'c-list-1' }));
    devRecorder.clear();
    // The caller is in the room's channel, so it is visible without any lookup.
    await interact(command('rooms', { guildId, channelId: 'c-list-1', permissions: '0' }));
    const lines = edits()[0].split('\n');
    expect(lines[0]).toBe('Rooms in this server:');
    expect(lines[1]).toMatch(/^<#c-list-1>: .+, 0 watching, https:\/\/quiz\.example\/r\/[a-z0-9]{10}$/);
    expect(lines).toHaveLength(2);
    await interact(command('end', { guildId, channelId: 'c-list-1' }));
  });

  describe('rooms and channel visibility', () => {
    const VIEW = 1024;
    const GUILD = 'g-vis';
    const guildData = { id: GUILD, owner_id: 'someone-else', roles: [{ id: GUILD, permissions: String(VIEW) }] };
    const open = { id: 'c-open', type: 0, permission_overwrites: [] };
    const secret = {
      id: 'c-secret',
      type: 0,
      permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: String(VIEW) }],
    };
    const channels = { 'c-open': open, 'c-secret': secret, 'c-open-2': { ...open, id: 'c-open-2' } };

    async function openThree() {
      for (const channelId of ['c-open', 'c-secret', 'c-open-2']) await interact(command('start', { guildId: GUILD, channelId }));
      devRecorder.clear();
    }
    const endAll = async () => {
      for (const channelId of ['c-open', 'c-secret', 'c-open-2']) await interact(command('end', { guildId: GUILD, channelId }));
    };
    const useRest = (getChannel) => {
      devRecorder.respondWith('getGuild', async () => ({ ok: true, data: guildData }));
      devRecorder.respondWith('getChannel', getChannel);
    };
    const found = () => async (cid) => (channels[cid] ? { ok: true, data: channels[cid] } : { ok: false, status: 404 });

    it('rooms hides rooms in channels the caller cannot see', async () => {
      await openThree();
      try {
        useRest(found());
        await interact(command('rooms', { guildId: GUILD, channelId: 'c-elsewhere', permissions: '0', roles: [] }));
        const lines = edits()[0].split('\n');
        expect(lines).toHaveLength(4);
        expect(lines[0]).toBe('Rooms in this server:');
        expect(lines.slice(1, 3).every((l) => /^<#c-open(-2)?>:/.test(l))).toBe(true);
        expect(lines[3]).toBe('(+1 more in channels you cannot see)');
      } finally {
        await endAll();
      }
    });

    it('administrators see every room', async () => {
      await openThree();
      try {
        useRest(found());
        await interact(command('rooms', { guildId: GUILD, channelId: 'c-elsewhere', permissions: '8' }));
        const lines = edits()[0].split('\n');
        expect(lines).toHaveLength(4);
        expect(lines.some((l) => l.includes('(+'))).toBe(false);
        expect(calls('getGuild')).toHaveLength(0);
      } finally {
        await endAll();
      }
    });

    it('a channel that cannot be checked is hidden', async () => {
      await openThree();
      try {
        useRest(async (cid) => (cid === 'c-open-2' ? { ok: false, status: 403 } : found()(cid)));
        await interact(command('rooms', { guildId: GUILD, channelId: 'c-elsewhere', permissions: '0' }));
        const lines = edits()[0].split('\n');
        expect(lines).toHaveLength(3);
        expect(lines[1]).toMatch(/^<#c-open>:/);
        expect(lines[2]).toBe('(+2 more in channels you cannot see)');
      } finally {
        await endAll();
      }
    });

    it('rooms says so when none of the rooms can be seen', async () => {
      await interact(command('start', { guildId: GUILD, channelId: 'c-secret' }));
      devRecorder.clear();
      try {
        useRest(found());
        await interact(command('rooms', { guildId: GUILD, channelId: 'c-elsewhere', permissions: '0' }));
        expect(edits()).toEqual([
          'No rooms you can see are running in this server.\n(+1 more in channels you cannot see)',
        ]);
      } finally {
        await interact(command('end', { guildId: GUILD, channelId: 'c-secret' }));
      }
    });
  });

  it('help names the games', async () => {
    const res = await interact(command('help'));
    const json = await res.json();
    expect(json.type).toBe(4);
    expect(json.data.flags).toBe(64);
    for (const key of ['universities', 'livehouses', 'festivals']) expect(json.data.content).toContain(key);
    expect(json.data.content).toContain('/rank [game|all]');
    expect(json.data.content).toContain('/reset <game|all>');
    expect(json.data.content).toContain(
      "/start, /end, /game and /host need Manage Channels or the host role; the room's opener can also use /end, /game and /host",
    );
  });
});
