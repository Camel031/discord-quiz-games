import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../../worker/commands.js';
import { devRecorder } from '../../worker/discord.js';
import { settingsCommand } from '../../worker/guildcommands.js';
import { getGuildSettings } from '../../worker/guilds.js';
import { roomName } from '../../worker/registry.js';
import { applySchema } from './helpers.js';
import { command, interact, setupInteractions } from './interact.js';

const MANAGE_SERVER = '32';
const MANAGE_CHANNELS = '16';
const NEED_MANAGE_SETTINGS = 'Only members with Manage Server permission can change the settings.';
const NEED_HOST = 'You need the Manage Channels permission or the host role to host here.';
const USER_BLOCKED = 'You cannot host quiz rooms.';
const GUILD_BLOCKED = 'This server cannot open quiz rooms.';
const NO_ROLE = 'Host role: none (members with Manage Channels can host)';

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
});
beforeEach(() => devRecorder.clear());

const calls = (method) => devRecorder.calls.filter((c) => c.method === method);
const edits = () => calls('editOriginal').map((c) => c.args[1].content);
const roomRows = (guildId) =>
  env.DB.prepare('SELECT code, channel_id, ended_at FROM rooms WHERE guild_id = ?').bind(guildId).all().then((r) => r.results);

const show = (guildId) =>
  interact(command('settings', { guildId, channelId: 'c-s', permissions: MANAGE_SERVER, options: [{ type: 1, name: 'show' }] }));
const setRole = (guildId, role) =>
  interact(
    command('settings', {
      guildId,
      channelId: 'c-s',
      permissions: MANAGE_SERVER,
      options: [{ type: 1, name: 'host-role', options: role ? [{ type: 8, name: 'role', value: role }] : [] }],
    }),
  );

describe('/settings', () => {
  it('settings needs manage server', async () => {
    const res = await interact(command('settings', { guildId: 'g-set-perm', channelId: 'c-s', permissions: '16', options: [{ type: 1, name: 'show' }] }));
    const json = await res.json();
    expect(json).toMatchObject({ type: 4, data: { flags: 64, content: NEED_MANAGE_SETTINGS } });
  });

  it('settings sets, shows and clears the host role', async () => {
    const guildId = 'g-set';
    let json = await (await setRole(guildId, 'r1')).json();
    expect(json).toMatchObject({
      type: 4,
      data: { flags: 64, content: 'Host role set to <@&r1>. Members with this role or Manage Channels can host.' },
    });
    json = await (await show(guildId)).json();
    expect(json.data.content).toContain('<@&r1>');
    expect(json.data.allowed_mentions).toEqual({ parse: [] });
    json = await (await setRole(guildId)).json();
    expect(json.data.content).toBe('Host role cleared. Members with Manage Channels can host.');
    json = await (await show(guildId)).json();
    expect(json).toMatchObject({
      type: 4,
      data: { flags: 64, content: `${NO_ROLE}\nLobby: off\nCross-server leaderboard: off` },
    });
  });
});

const toggle = (guildId, name, enabled, permissions = MANAGE_SERVER) =>
  interact(
    command('settings', {
      guildId,
      channelId: 'c-s',
      permissions,
      options: [{ type: 1, name, options: [{ type: 5, name: 'enabled', value: enabled }] }],
    }),
  );
const lobbyRows = (guildId) =>
  env.DB.prepare('SELECT code FROM lobby_rooms WHERE guild_id = ?').bind(guildId).all().then((r) => r.results);
const addLobbyRow = (code, guildId) =>
  env.DB
    .prepare(
      'INSERT INTO lobby_rooms (code, guild_id, guild_name, game, found, total, viewers, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 10, 0, 1, 1)',
    )
    .bind(code, guildId, 'Test Server', 'universities')
    .run();
const nameIs = (name) => devRecorder.respondWith('getGuild', async () => ({ ok: true, status: 200, data: { name } }));

describe('/settings lobby and leaderboard', () => {
  it('lobby on stores the server name', async () => {
    const guildId = 'g-lobby-on';
    nameIs('Test Server');
    const json = await (await toggle(guildId, 'lobby', true)).json();
    expect(json).toMatchObject({
      type: 4,
      data: {
        flags: 64,
        content:
          "Rooms opened from now on are listed in the public lobby at https://quiz.example/lobby/. Players' nicknames will be shown there.",
      },
    });
    expect(calls('getGuild')[0].args[0]).toBe(guildId);
    expect(await getGuildSettings(env.DB, guildId)).toMatchObject({ lobby: true, leaderboard: false, guildName: 'Test Server' });
  });

  it('lobby on fails cleanly when the name cannot be read', async () => {
    const guildId = 'g-lobby-fail';
    devRecorder.respondWith('getGuild', async () => ({ ok: false, status: 500 }));
    const json = await (await toggle(guildId, 'lobby', true)).json();
    expect(json).toMatchObject({ type: 4, data: { flags: 64, content: "Could not read this server's name. Please try again." } });
    expect(await getGuildSettings(env.DB, guildId)).toMatchObject({ lobby: false, guildName: null });
  });

  it("lobby off removes the server's lobby rows", async () => {
    const guildId = 'g-lobby-off';
    nameIs('Test Server');
    await toggle(guildId, 'lobby', true);
    await interact(command('start', { guildId, channelId: 'c-lobby-off' }));
    const [{ code }] = await roomRows(guildId);
    const stub = env.ROOM.getByName(roomName(guildId, 'c-lobby-off'));
    // /start listed the room, which wrote its row at once.
    expect(await runInDurableObject(stub, (instance) => instance.meta.lobby)).toBe(true);
    expect(await lobbyRows(guildId)).toEqual([{ code }]);
    await addLobbyRow('other-code', 'g-lobby-other');

    const json = await (await toggle(guildId, 'lobby', false)).json();
    expect(json.data.content).toBe('Rooms in this server are no longer listed in the lobby.');
    expect(await lobbyRows(guildId)).toEqual([]);
    expect(await lobbyRows('g-lobby-other')).toHaveLength(1);
    expect(await getGuildSettings(env.DB, guildId)).toMatchObject({ lobby: false, guildName: 'Test Server' });
    expect(await runInDurableObject(stub, (instance) => instance.meta.lobby)).toBe(false);
  });

  it('lobby off says so when a room could not be told', async () => {
    const guildId = 'g-lobby-off-fail';
    await interact(command('start', { guildId, channelId: 'c-lobby-off-fail' }));
    const unreachable = async () => {
      throw new Error('room is unreachable');
    };
    const failing = { ...env, ROOM: { getByName: () => ({ setLobby: unreachable }) } };
    const interaction = command('settings', {
      guildId,
      channelId: 'c-s',
      permissions: MANAGE_SERVER,
      options: [{ type: 1, name: 'lobby', options: [{ type: 5, name: 'enabled', value: false }] }],
    });
    const res = await settingsCommand({ env: failing, interaction, memberBits: 32n, origin: 'https://quiz.example' });
    expect((await res.json()).data.content).toBe(
      'Rooms in this server are no longer listed in the lobby. A running room may stay listed for a few minutes.',
    );
  });

  it('leaderboard on and off', async () => {
    const guildId = 'g-board';
    let json = await (await toggle(guildId, 'leaderboard', true)).json();
    expect(json).toMatchObject({
      type: 4,
      data: {
        flags: 64,
        content: 'Scores from this server now count toward the cross-server leaderboard, for players who chose /profile public.',
      },
    });
    expect(await getGuildSettings(env.DB, guildId)).toMatchObject({ leaderboard: true });
    json = await (await toggle(guildId, 'leaderboard', false)).json();
    expect(json.data.content).toBe('Scores from this server no longer count toward the cross-server leaderboard.');
    expect(await getGuildSettings(env.DB, guildId)).toMatchObject({ leaderboard: false });
  });

  it('lobby and leaderboard need manage server', async () => {
    for (const name of ['lobby', 'leaderboard']) {
      const json = await (await toggle('g-board-perm', name, true, '16')).json();
      expect(json.data.content).toBe(NEED_MANAGE_SETTINGS);
    }
    expect(await getGuildSettings(env.DB, 'g-board-perm')).toMatchObject({ lobby: false, leaderboard: false });
  });

  it('show lists every setting', async () => {
    const guildId = 'g-show-all';
    nameIs('Test Server');
    await setRole(guildId, 'r9');
    await toggle(guildId, 'lobby', true);
    await toggle(guildId, 'leaderboard', true);
    const json = await (await show(guildId)).json();
    expect(json.data.content).toBe('Host role: <@&r9>\nLobby: on\nCross-server leaderboard: on');
  });

  it('declares the new subcommands', () => {
    const byName = Object.fromEntries(COMMANDS.map((c) => [c.name, c]));
    for (const name of ['lobby', 'leaderboard']) {
      const sub = byName.settings.options.find((o) => o.name === name);
      expect(sub.type).toBe(1);
      expect(sub.options).toMatchObject([{ type: 5, name: 'enabled', required: true }]);
    }
    expect(byName.profile.options.map((o) => o.name)).toEqual(['delete', 'public', 'private']);
  });
});

describe('host role', () => {
  it('a host role member may start, end, switch and rotate', async () => {
    const guildId = 'g-role';
    await setRole(guildId, 'r1');
    const member = { guildId, channelId: 'c-role', permissions: '0', roles: ['r1'], userId: 'helper' };
    await interact(command('start', member));
    expect(await roomRows(guildId)).toHaveLength(1);
    expect(edits()[0]).toMatch(/^Host link/);
    for (const [name, options, expected] of [
      ['game', [{ name: 'game', type: 3, value: 'livehouses' }], /^Switched to /],
      ['host', undefined, /^New host link/],
      ['end', undefined, /^Room ended\.$/],
    ]) {
      devRecorder.clear();
      // A different member than the opener, so only the host role gives the right.
      await interact(command(name, { ...member, userId: 'other-helper', options }));
      expect(edits()[0]).toMatch(expected);
    }
  });

  it('the @everyone role as host role lets every member host', async () => {
    // The @everyone role has the server's ID and is never listed in a member's roles.
    const guildId = '1000000000000000301';
    await setRole(guildId, guildId);
    const member = { guildId, channelId: 'c-everyone', permissions: '0', roles: [], userId: 'anyone' };
    await interact(command('start', member));
    expect(await roomRows(guildId)).toHaveLength(1);
    expect(edits()[0]).toMatch(/^Host link/);
    devRecorder.clear();
    await interact(command('end', { ...member, userId: 'someone-else' }));
    expect(edits()[0]).toMatch(/^Room ended\.$/);
  });

  it('without the role or manage channels start is refused', async () => {
    const guildId = 'g-norole';
    await setRole(guildId, 'r1');
    const res = await interact(command('start', { guildId, channelId: 'c-norole', permissions: '0', roles: ['r2'] }));
    expect(await res.json()).toMatchObject({ type: 4, data: { flags: 64, content: NEED_HOST } });
    expect(await roomRows(guildId)).toHaveLength(0);
  });
});

describe('block lists', () => {
  it('a blocked server cannot start', async () => {
    const guildId = 'g-blocked';
    await env.DB.prepare('INSERT INTO blocked_guilds (guild_id, no_start, created_at) VALUES (?, 1, ?)').bind(guildId, 1).run();
    await interact(command('start', { guildId, channelId: 'c-b1' }));
    expect(edits()).toEqual([GUILD_BLOCKED]);
    expect(await roomRows(guildId)).toHaveLength(0);

    await env.DB.prepare('UPDATE blocked_guilds SET no_start = 0 WHERE guild_id = ?').bind(guildId).run();
    devRecorder.clear();
    await interact(command('start', { guildId, channelId: 'c-b1' }));
    expect(edits()[0]).toMatch(/^Host link/);
    expect(await roomRows(guildId)).toHaveLength(1);
  });

  it('a blocked user cannot start or host', async () => {
    const guildId = 'g-user-block';
    const base = { guildId, channelId: 'c-u1', permissions: MANAGE_CHANNELS, userId: 'u1' };
    await interact(command('start', base));
    expect(await roomRows(guildId)).toHaveLength(1);
    await env.DB.prepare('INSERT INTO blocked_users (user_id, created_at) VALUES (?, ?)').bind('u1', 1).run();

    for (const [name, options] of [
      ['end', undefined],
      ['game', [{ name: 'game', type: 3, value: 'livehouses' }]],
      ['host', undefined],
    ]) {
      devRecorder.clear();
      await interact(command(name, { ...base, options }));
      expect(edits()).toEqual([USER_BLOCKED]);
    }
    expect((await roomRows(guildId))[0].ended_at).toBeNull();

    devRecorder.clear();
    await interact(command('start', { ...base, channelId: 'c-u2' }));
    expect(edits()).toEqual([USER_BLOCKED]);
    expect(await roomRows(guildId)).toHaveLength(1);

    devRecorder.clear();
    await interact(command('end', { guildId, channelId: 'c-u1', permissions: MANAGE_CHANNELS, userId: 'u2' }));
    expect(edits()).toEqual(['Room ended.']);
  });
});

describe('command declarations', () => {
  it('host commands are visible to every member', () => {
    const byName = Object.fromEntries(COMMANDS.map((c) => [c.name, c]));
    for (const name of ['start', 'end', 'game', 'host']) {
      expect(byName[name]).not.toHaveProperty('default_member_permissions');
    }
    expect(byName.settings.default_member_permissions).toBe('32');
    expect(byName.reset.default_member_permissions).toBe('32');
  });

  it('the /rank description names both boards', () => {
    const rank = COMMANDS.find((c) => c.name === 'rank');
    expect(rank.description).toMatch(/this server/);
    expect(rank.description).toMatch(/cross-server/);
    expect(rank.description.length).toBeLessThanOrEqual(100);
    expect(rank.options[0].choices.map((c) => c.value)).toContain('global');
  });
});
