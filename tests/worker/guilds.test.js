import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMMANDS } from '../../worker/commands.js';
import { devRecorder } from '../../worker/discord.js';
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
    expect(json).toMatchObject({ type: 4, data: { flags: 64, content: NO_ROLE } });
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
});
