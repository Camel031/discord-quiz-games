import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMINISTRATOR,
  MANAGE_THREADS,
  PRIVATE_THREAD,
  THREAD_TYPES,
  VIEW_CHANNEL,
  basePermissions,
  channelPermissions,
  visibleRooms,
} from '../../worker/visibility.js';

const GUILD_ID = 'g1';
const guild = (roles, extra = {}) => ({ id: GUILD_ID, owner_id: 'owner', roles, ...extra });
const everyone = (permissions) => ({ id: GUILD_ID, permissions: String(permissions) });
const allBits = ~0n & 0xffffffffffffffffn;

test('constants follow the Discord documentation', () => {
  assert.equal(VIEW_CHANNEL, 1024n);
  assert.equal(MANAGE_THREADS, 1n << 34n);
  assert.equal(ADMINISTRATOR, 8n);
  assert.deepEqual(THREAD_TYPES, [10, 11, 12]);
  assert.equal(PRIVATE_THREAD, 12);
});

test('the owner sees everything', () => {
  const base = basePermissions({ userId: 'owner', memberRoles: [], guild: guild([everyone(0)]) });
  assert.equal(base, allBits);
});

test('an administrator role sees everything', () => {
  const g = guild([everyone(0), { id: 'r-admin', permissions: String(ADMINISTRATOR) }]);
  const base = basePermissions({ userId: 'u', memberRoles: ['r-admin'], guild: g });
  assert.equal(base, allBits);
  const hidden = [{ id: GUILD_ID, type: 0, allow: '0', deny: String(VIEW_CHANNEL) }];
  assert.equal(channelPermissions(base, { userId: 'u', memberRoles: ['r-admin'], guildId: GUILD_ID, overwrites: hidden }), base);
});

test('missing roles or an empty guild give no permissions instead of throwing', () => {
  assert.equal(basePermissions({ userId: 'u', memberRoles: undefined, guild: {} }), 0n);
  assert.equal(basePermissions({ userId: undefined, memberRoles: [], guild: { roles: [] } }), 0n);
  assert.equal(channelPermissions(0n, { userId: 'u', guildId: GUILD_ID, overwrites: undefined }), 0n);
});

test('@everyone denied but a role allowed can view', () => {
  const g = guild([everyone(VIEW_CHANNEL), { id: 'r1', permissions: '0' }]);
  const base = basePermissions({ userId: 'u', memberRoles: ['r1'], guild: g });
  const overwrites = [
    { id: GUILD_ID, type: 0, allow: '0', deny: String(VIEW_CHANNEL) },
    { id: 'r1', type: 0, allow: String(VIEW_CHANNEL), deny: '0' },
  ];
  const perms = channelPermissions(base, { userId: 'u', memberRoles: ['r1'], guildId: GUILD_ID, overwrites });
  assert.ok((perms & VIEW_CHANNEL) === VIEW_CHANNEL);
  const without = channelPermissions(base, { userId: 'u', memberRoles: [], guildId: GUILD_ID, overwrites });
  assert.ok((without & VIEW_CHANNEL) === 0n);
});

test('a member overwrite deny hides the channel', () => {
  const base = VIEW_CHANNEL;
  const overwrites = [{ id: 'u', type: 1, allow: '0', deny: String(VIEW_CHANNEL) }];
  const perms = channelPermissions(base, { userId: 'u', memberRoles: [], guildId: GUILD_ID, overwrites });
  assert.ok((perms & VIEW_CHANNEL) === 0n);
});

test('role allows beat role denies', () => {
  const overwrites = [
    { id: 'r1', type: 0, allow: '0', deny: String(VIEW_CHANNEL) },
    { id: 'r2', type: 0, allow: String(VIEW_CHANNEL), deny: '0' },
  ];
  const perms = channelPermissions(0n, { userId: 'u', memberRoles: ['r1', 'r2'], guildId: GUILD_ID, overwrites });
  assert.ok((perms & VIEW_CHANNEL) === VIEW_CHANNEL);
});

// A fake Discord client whose answers come from tables.
function fakeDiscord({ guildData, channels = {}, members = {} }) {
  const calls = [];
  return {
    calls,
    getGuild: async (id) => {
      calls.push(['getGuild', id]);
      return guildData ? { ok: true, data: guildData } : { ok: false, status: 500 };
    },
    getChannel: async (id) => {
      calls.push(['getChannel', id]);
      return channels[id] ? { ok: true, data: channels[id] } : { ok: false, status: 403 };
    },
    getThreadMember: async (channelId, userId) => {
      calls.push(['getThreadMember', channelId, userId]);
      return members[`${channelId}:${userId}`] ? { ok: true, data: {} } : { ok: false, status: 404 };
    },
  };
}

const interaction = (extra = {}) => ({
  guild_id: GUILD_ID,
  channel_id: 'c-here',
  member: { permissions: '0', roles: [], user: { id: 'u' } },
  ...extra,
});
const room = (channelId) => ({ channelId, guildId: GUILD_ID, code: `code-${channelId}` });
const codes = (rooms) => rooms.map((r) => r.channelId);

test('visibleRooms: the channel of the interaction is always visible without any call', async () => {
  const discord = fakeDiscord({});
  const out = await visibleRooms({ discord, interaction: interaction(), rooms: [room('c-here')] });
  assert.deepEqual(codes(out.visible), ['c-here']);
  assert.equal(out.hidden, 0);
  assert.equal(discord.calls.length, 0);
});

test('visibleRooms: Administrator in the interaction sees all and calls nothing', async () => {
  const discord = fakeDiscord({});
  const i = interaction({ member: { permissions: String(ADMINISTRATOR), roles: [], user: { id: 'u' } } });
  const out = await visibleRooms({ discord, interaction: i, rooms: [room('a'), room('b')] });
  assert.deepEqual(codes(out.visible), ['a', 'b']);
  assert.equal(discord.calls.length, 0);
});

test('visibleRooms: threads use the parent channel', async () => {
  const discord = fakeDiscord({
    guildData: guild([everyone(VIEW_CHANNEL)]),
    channels: {
      't-open': { id: 't-open', type: 11, parent_id: 'p-open' },
      'p-open': { id: 'p-open', type: 0, permission_overwrites: [] },
      't-closed': { id: 't-closed', type: 11, parent_id: 'p-closed' },
      'p-closed': {
        id: 'p-closed',
        type: 0,
        permission_overwrites: [{ id: GUILD_ID, type: 0, allow: '0', deny: String(VIEW_CHANNEL) }],
      },
    },
  });
  const out = await visibleRooms({ discord, interaction: interaction(), rooms: [room('t-open'), room('t-closed')] });
  assert.deepEqual(codes(out.visible), ['t-open']);
  assert.equal(out.hidden, 1);
  assert.equal(discord.calls.filter((c) => c[0] === 'getGuild').length, 1);
});

test('a private thread needs manage threads or membership', async () => {
  const channels = {
    'priv-a': { id: 'priv-a', type: PRIVATE_THREAD, parent_id: 'p' },
    'priv-b': { id: 'priv-b', type: PRIVATE_THREAD, parent_id: 'p' },
    p: { id: 'p', type: 0, permission_overwrites: [] },
  };
  const base = guild([everyone(VIEW_CHANNEL)]);
  const plain = fakeDiscord({ guildData: base, channels, members: { 'priv-a:u': true } });
  const out = await visibleRooms({ discord: plain, interaction: interaction(), rooms: [room('priv-a'), room('priv-b')] });
  assert.deepEqual(codes(out.visible), ['priv-a']);
  assert.equal(out.hidden, 1);

  const manager = fakeDiscord({ guildData: guild([everyone(VIEW_CHANNEL | MANAGE_THREADS)]), channels });
  const out2 = await visibleRooms({ discord: manager, interaction: interaction(), rooms: [room('priv-a'), room('priv-b')] });
  assert.deepEqual(codes(out2.visible), ['priv-a', 'priv-b']);
  assert.equal(manager.calls.filter((c) => c[0] === 'getThreadMember').length, 0);
});

test('a failing REST call or a missing guild hides the room', async () => {
  const noGuild = fakeDiscord({ channels: { x: { id: 'x', type: 0 } } });
  const out = await visibleRooms({ discord: noGuild, interaction: interaction(), rooms: [room('x')] });
  assert.equal(out.visible.length, 0);
  assert.equal(out.hidden, 1);

  const noChannel = fakeDiscord({ guildData: guild([everyone(VIEW_CHANNEL)]) });
  const out2 = await visibleRooms({ discord: noChannel, interaction: interaction(), rooms: [room('x')] });
  assert.equal(out2.hidden, 1);
});

test('empty guild and channel data (the dev recorder) hide every other room', async () => {
  const empty = {
    getGuild: async () => ({ ok: true, data: {} }),
    getChannel: async () => ({ ok: true, data: {} }),
    getThreadMember: async () => ({ ok: true, data: {} }),
  };
  const out = await visibleRooms({ discord: empty, interaction: interaction(), rooms: [room('x'), room('c-here')] });
  assert.deepEqual(codes(out.visible), ['c-here']);
  assert.equal(out.hidden, 1);
});
