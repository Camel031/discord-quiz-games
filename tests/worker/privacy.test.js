import { env } from 'cloudflare:workers';
import {
  createExecutionContext,
  createScheduledController,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecorder, devRecorder } from '../../worker/discord.js';
import { shardOf } from '../../worker/gatewaycore.js';
import { profileCommand } from '../../worker/guildcommands.js';
import { setHostRole } from '../../worker/guilds.js';
import { getPublicUserIds, setProfile } from '../../worker/profiles.js';
import worker from '../../worker/index.js';
import { CLEANUP_GUILDS_PER_RUN } from '../../worker/limits.js';
import { cleanupGuilds, forgetUserEverywhere, removeGuild } from '../../worker/privacy.js';
import { CODES_PER_DELETE, openRoom, roomName } from '../../worker/registry.js';
import { saveRoom } from '../../worker/roomstore.js';
import { applyScoreBatch } from '../../worker/scores.js';
import { applySchema } from './helpers.js';
import { command, directMessage, interact, setupInteractions } from './interact.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DELETED = 'Your quiz scores in every server were deleted.';
const NOT_DELETED = 'Some of your data could not be deleted. Please try again later.';
const PROFILE_DELETE = [{ type: 1, name: 'delete' }];

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
});
beforeEach(() => devRecorder.clear());

// The tests in this file share one D1, and the cleanup removes every server it is not told about,
// so each test makes its own IDs and checks what it made ("contains A, not B").
let serial = 0n;
/** A fresh 18-digit, snowflake-like ID; each is 2^22 past the last, so consecutive IDs change shard. */
function newId() {
  serial += 1n;
  return String(100000000000000000n + (serial << 22n));
}

function idInShard(shard, shardCount) {
  for (;;) {
    const id = newId();
    if (shardOf(id, shardCount) === shard) return id;
  }
}

const stat = (name, points) => ({ name, points, correct: points, attempts: points, repeats: 0 });
let seeded = 0;

/** Write scores straight into D1 as one room flush; players is { <userId>: stats }. */
async function seedScores(guildId, players) {
  seeded += 1;
  await applyScoreBatch(env.DB, { roomCode: `seed-${seeded}`, guildId, seq: 1, games: { universities: players }, now: Date.now() });
}

async function openTestRoom(guildId, channelId, hostUserId = 'host-1') {
  const now = Date.now();
  const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId, now });
  const stub = env.ROOM.getByName(roomName(guildId, channelId));
  await stub.open({ code, guildId, channelId, hostUserId, game: 'universities', now });
  const chat = (messageId, content, authorId, name) => stub.chatMessage({ messageId, guildId, channelId, authorId, name, content });
  return { stub, code, channelId, chat };
}

async function endedRoom(guildId, channelId, hostUserId = 'host-1') {
  const room = await openTestRoom(guildId, channelId, hostUserId);
  await room.stub.end('command');
  return room;
}

/** Make the room's pending scores due and run its alarm, as the flush timer would. */
async function flushNow(stub) {
  await runInDurableObject(stub, (instance, state) => {
    instance.scores.dueAt = Date.now() - 1000;
    saveRoom(state.storage.kv, { scores: instance.scores });
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}

async function runDailyPurge() {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController(), env, ctx);
  await waitOnExecutionContext(ctx);
}

/** A copy of env in which one method of one channel's Room DO fails; every other call is real. */
function withFailingRoom(guildId, channelId, method) {
  const getByName = (name) => {
    const stub = env.ROOM.getByName(name);
    if (name !== roomName(guildId, channelId)) return stub;
    const fail = async () => {
      throw new Error('room is unreachable');
    };
    return {
      info: () => stub.info(),
      end: (reason) => stub.end(reason),
      dropPendingScores: (game) => stub.dropPendingScores(game),
      [method]: fail,
    };
  };
  return { ...env, ROOM: { getByName } };
}

/** A copy of env in which end() fails in the Room DOs of the given [guildId, channelId] pairs. */
function withFailingEnds(channels) {
  const names = new Set(channels.map(([guildId, channelId]) => roomName(guildId, channelId)));
  const getByName = (name) => {
    const stub = env.ROOM.getByName(name);
    if (!names.has(name)) return stub;
    return {
      info: () => stub.info(),
      dropPendingScores: (game) => stub.dropPendingScores(game),
      end: async () => {
        throw new Error('room is unreachable');
      },
    };
  };
  return { ...env, ROOM: { getByName } };
}

const edits = () => devRecorder.calls.filter((c) => c.method === 'editOriginal').map((c) => c.args[1].content);
const userRows = (userId) =>
  env.DB.prepare('SELECT guild_id, points FROM scores WHERE user_id = ? ORDER BY guild_id').bind(userId).all().then((r) => r.results);
const countIn = (table, guildId) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE guild_id = ?`).bind(guildId).first('n');
const hostOf = (code) => env.DB.prepare('SELECT host_user_id FROM rooms WHERE code = ?').bind(code).first('host_user_id');

describe('/profile delete', () => {
  it('profile delete removes a player everywhere', async () => {
    const [guildA, guildB, player, other] = [newId(), newId(), newId(), newId()];
    await seedScores(guildA, { [player]: stat('alice', 2), [other]: stat('bob', 1) });
    await seedScores(guildB, { [player]: stat('alice', 3) });
    const ended = await endedRoom(guildA, newId(), player);
    const open = await openTestRoom(guildA, newId(), player);
    expect((await open.chat('m1', '臺大', player, 'alice')).statuses).toEqual(['correct']);
    expect((await open.chat('m2', '政大', other, 'bob')).statuses).toEqual(['correct']);

    const res = await interact(command('profile', { guildId: guildA, channelId: 'c-profile', userId: player, options: PROFILE_DELETE }));
    const json = await res.json();
    expect(json.type).toBe(5);
    expect(json.data.flags).toBe(64);
    expect(edits()).toEqual([DELETED]);
    expect(await userRows(player)).toEqual([]);

    // The open room writes what it still had: the other player's answer only.
    await flushNow(open.stub);
    expect(await userRows(player)).toEqual([]);
    expect(await userRows(other)).toEqual([{ guild_id: guildA, points: 2 }]);
    expect(await hostOf(ended.code)).toBe('');
    expect(await hostOf(open.code)).toBe('');
    const room = await runInDurableObject(open.stub, (instance) => ({ host: instance.meta.hostUserId, tally: instance.tally }));
    expect(room.host).toBe('');
    expect(Object.keys(room.tally.universities)).toEqual([other]);
  });

  it('profile delete works in a direct message', async () => {
    const [guildId, player] = [newId(), newId()];
    await seedScores(guildId, { [player]: stat('alice', 1) });
    const res = await interact(directMessage('profile', { userId: player, options: PROFILE_DELETE }));
    const json = await res.json();
    expect(json.type).toBe(5);
    expect(json.data.flags).toBe(64);
    expect(edits()).toEqual([DELETED]);
    expect(await userRows(player)).toEqual([]);
  });

  it('a profile delete that fails says so', async () => {
    const discord = createRecorder();
    const DB = {
      prepare: () => {
        throw new Error('D1 is down');
      },
    };
    await profileCommand({ env: { ...env, DB }, discord, interaction: { token: 't', user: { id: newId() } } });
    expect(discord.calls.map((c) => c.args[1].content)).toEqual([NOT_DELETED]);
  });

  it('forgetting a player everywhere needs a user ID', async () => {
    const [guildId, player, other] = [newId(), newId(), newId()];
    await seedScores(guildId, { [player]: stat('alice', 1), [other]: stat('bob', 1) });
    const { stub, chat } = await openTestRoom(guildId, newId(), player);
    await chat('m1', '臺大', player, 'alice');
    await chat('m2', '政大', other, 'bob');
    for (const userId of [undefined, '']) {
      const error = await forgetUserEverywhere(env, userId).then(() => null, (err) => err);
      expect(error?.message).toMatch(/user ID/);
    }
    const room = await runInDurableObject(stub, (instance) => ({
      host: instance.meta.hostUserId,
      players: Object.keys(instance.tally.universities).sort(),
    }));
    expect(room).toEqual({ host: player, players: [player, other].sort() });
    expect(await userRows(player)).toHaveLength(1);
    expect(await userRows(other)).toHaveLength(1);
  });

  it('a profile delete without a user ID says it failed and deletes nothing', async () => {
    const discord = createRecorder();
    const queries = [];
    const DB = {
      prepare: (sql) => {
        queries.push(sql);
        return env.DB.prepare(sql);
      },
      batch: (statements) => env.DB.batch(statements),
    };
    for (const interaction of [{ token: 't' }, { token: 't', member: { user: {} } }, { token: 't', user: { id: '' } }]) {
      await profileCommand({ env: { ...env, DB }, discord, interaction });
    }
    expect(discord.calls.map((c) => c.args[1].content)).toEqual([NOT_DELETED, NOT_DELETED, NOT_DELETED]);
    expect(queries).toEqual([]);
  });

  it('a score write in progress does not bring the deleted scores back', async () => {
    const [guildId, player, other] = [newId(), newId(), newId()];
    const { stub, chat } = await openTestRoom(guildId, newId());
    await chat('m1', '臺大', player, 'alice');
    await chat('m2', '政大', other, 'bob');
    // Switching games sends both scores to D1; the batch waits at a gate on the way.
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
    const forgetting = forgetUserEverywhere(env, player);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runInDurableObject(stub, () => openGate());
    await forgetting;
    await runInDurableObject(stub, async (instance) => {
      while (instance.scoreWrite !== null) await instance.scoreWrite;
    });
    expect(await userRows(other)).toHaveLength(1); // the batch did land
    expect(await userRows(player)).toEqual([]);
  });

  it('a room that fails does not stop the rest of a profile delete', async () => {
    const [guildId, player] = [newId(), newId()];
    await seedScores(guildId, { [player]: stat('alice', 1) });
    const broken = await openTestRoom(guildId, newId(), player);
    const working = await openTestRoom(guildId, newId(), player);
    const error = await forgetUserEverywhere(withFailingRoom(guildId, broken.channelId, 'forgetUser'), player)
      .then(() => null, (err) => err);
    expect(error?.message).toMatch(/^1 of \d+ rooms/);
    const storedHost = (room) => runInDurableObject(room.stub, (instance, state) => state.storage.kv.get('meta').hostUserId);
    expect(await storedHost(working)).toBe('');
    expect(await userRows(player)).toEqual([]);
    expect([await hostOf(broken.code), await hostOf(working.code)]).toEqual(['', '']);

    // Trying again reaches the room that failed, though D1 no longer names its host.
    expect(await storedHost(broken)).toBe(player);
    await forgetUserEverywhere(env, player);
    expect(await storedHost(broken)).toBe('');
  });

  it('a host who deleted their data no longer hosts their room as its opener', async () => {
    const [guildId, channelId, player] = [newId(), newId(), newId()];
    const { stub } = await openTestRoom(guildId, channelId, player);
    // No permission bits and no host role: only being the room's opener gives the right.
    const switchTo = (game) =>
      interact(command('game', { guildId, channelId, userId: player, permissions: '0', options: [{ name: 'game', type: 3, value: game }] }));
    await switchTo('livehouses');
    expect(edits()).toHaveLength(1);
    expect(edits()[0]).toMatch(/^Switched to /);

    await interact(command('profile', { guildId, channelId, userId: player, options: PROFILE_DELETE }));
    devRecorder.clear();
    await switchTo('universities');
    expect(edits()).toEqual(['You need the Manage Channels permission or the host role to host here.']);
    expect((await stub.info()).current).toBe('livehouses');
    await stub.end('host');
  });

  it('only the delete subcommand deletes', async () => {
    const [guildId, player] = [newId(), newId()];
    await seedScores(guildId, { [player]: stat('alice', 1) });
    for (const options of [undefined, [{ type: 1, name: 'export' }]]) {
      const res = await interact(command('profile', { guildId, channelId: 'c-profile', userId: player, options }));
      expect((await res.json()).data.content).toBe('Unknown command.');
    }
    expect(await userRows(player)).toHaveLength(1);
  });

  it('help lists profile delete', async () => {
    const res = await interact(directMessage('help'));
    const text = (await res.json()).data.content;
    for (const line of ['/profile delete', '/profile public', '/profile private', '/settings lobby', '/settings leaderboard']) {
      expect(text).toContain(line);
    }
  });

  it('profile public uses the global name', async () => {
    const player = newId();
    const asUser = (user, userId = player) => ({ ...command('profile', { userId, options: [{ type: 1, name: 'public' }] }), member: { permissions: '0', user: { id: userId, ...user } } });
    let json = await (await interact(asUser({ global_name: 'Alice Wonder', username: 'alice01' }))).json();
    expect(json).toMatchObject({
      type: 4,
      data: {
        flags: 64,
        content: 'You will appear on the cross-server leaderboard as Alice Wonder. Use /profile private to hide your name.',
      },
    });
    expect(await getPublicUserIds(env.DB, [player])).toEqual(new Set([player]));
    expect((await env.DB.prepare('SELECT display_name FROM profiles WHERE user_id = ?').bind(player).first()).display_name).toBe('Alice Wonder');

    // With no global name, the username is used; a direct message carries user instead of member.
    const other = newId();
    const dm = directMessage('profile', { userId: other, options: [{ type: 1, name: 'public' }] });
    dm.user.username = 'bob02';
    json = await (await interact(dm)).json();
    expect(json.data.content).toContain('as bob02.');
    expect(await getPublicUserIds(env.DB, [other])).toEqual(new Set([other]));

    json = await (await interact(directMessage('profile', { userId: player, options: [{ type: 1, name: 'private' }] }))).json();
    expect(json).toMatchObject({ type: 4, data: { flags: 64, content: 'Your name is hidden from the cross-server leaderboard.' } });
    expect(await getPublicUserIds(env.DB, [player, other])).toEqual(new Set([other]));
  });

  it('profile public without a user ID says it failed and stores nothing', async () => {
    const res = await interact({ type: 2, token: 't-no-user', data: { name: 'profile', options: [{ type: 1, name: 'public' }] } });
    expect((await res.json()).data.content).toBe('Something went wrong. Please try again.');
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?').bind('').first()).n).toBe(0);
  });

  it('profile delete removes global data', async () => {
    const [player, other] = [newId(), newId()];
    const now = Date.now();
    for (const id of [player, other]) {
      await setProfile(env.DB, id, { isPublic: true, displayName: 'n' }, now);
      await env.DB.prepare('INSERT INTO global_scores (user_id, game, day, points, correct, updated_at) VALUES (?, ?, ?, 2, 1, ?)')
        .bind(id, 'universities', '2026-12-18', now)
        .run();
      for (const game of ['universities', 'all']) {
        await env.DB.prepare('INSERT INTO global_totals (user_id, game, points, correct, updated_at) VALUES (?, ?, 2, 1, ?)')
          .bind(id, game, now)
          .run();
      }
    }
    await forgetUserEverywhere(env, player);
    const count = (table, id) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).bind(id).first('n');
    expect(await count('profiles', player)).toBe(0);
    expect(await count('global_scores', player)).toBe(0);
    expect(await count('profiles', other)).toBe(1);
    expect(await count('global_scores', other)).toBe(1);
    expect(await count('global_totals', player)).toBe(0);
    expect(await count('global_totals', other)).toBe(2);
  });
});

describe('server removal', () => {
  it('a removed guild loses its data', async () => {
    const [guildA, guildB] = [newId(), newId()];
    await seedScores(guildA, { [newId()]: stat('alice', 1) });
    await seedScores(guildB, { [newId()]: stat('bob', 1) });
    await setHostRole(env.DB, guildA, newId(), Date.now());
    await setHostRole(env.DB, guildB, newId(), Date.now());
    await env.DB.prepare('INSERT INTO blocked_guilds (guild_id, created_at) VALUES (?, ?)').bind(guildA, Date.now()).run();
    const ended = await endedRoom(guildA, newId());
    const open = await openTestRoom(guildA, newId());
    // Not written yet: the end writes it, and the scores are deleted after that.
    expect((await open.chat('m1', '臺大', newId(), 'carol')).statuses).toEqual(['correct']);
    const untouched = await openTestRoom(guildB, newId());

    expect(await removeGuild(env, guildA)).toEqual({ erased: 2, remaining: 0 });
    const posts = devRecorder.calls.filter((c) => c.method === 'postMessage' && c.args[0] === open.channelId);
    expect(posts.some((c) => c.args[1].startsWith('Room ended. Results:'))).toBe(true);
    for (const table of ['scores', 'guild_settings', 'rooms']) expect(await countIn(table, guildA)).toBe(0);
    expect((await ended.stub.info()).code).toBeNull();
    expect((await open.stub.info()).code).toBeNull();
    expect(await countIn('blocked_guilds', guildA)).toBe(1);
    expect(await countIn('scores', guildB)).toBe(1);
    expect(await countIn('guild_settings', guildB)).toBe(1);
    expect(await untouched.stub.info()).toMatchObject({ open: true, code: untouched.code });
  });

  it('a removed guild leaves the lobby', async () => {
    const [guildA, guildB] = [newId(), newId()];
    const add = (code, guildId) =>
      env.DB
        .prepare('INSERT INTO lobby_rooms (code, guild_id, guild_name, game, found, total, viewers, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 10, 0, 1, 1)')
        .bind(code, guildId, 'Test Server', 'universities')
        .run();
    await add(`lobby-${guildA}`, guildA);
    await add(`lobby-${guildB}`, guildB);
    await removeGuild(env, guildA);
    expect(await countIn('lobby_rooms', guildA)).toBe(0);
    expect(await countIn('lobby_rooms', guildB)).toBe(1);
  });

  it('a room of a removed server whose end fails writes no scores back when it ends later', async () => {
    const guildId = newId();
    const { stub, chat, channelId } = await openTestRoom(guildId, newId());
    expect((await chat('m1', '臺大', newId(), 'carol')).statuses).toEqual(['correct']);
    expect(await removeGuild(withFailingRoom(guildId, channelId, 'end'), guildId)).toEqual({ erased: 0, remaining: 1 });
    expect(await countIn('scores', guildId)).toBe(0);
    // The room's own retry, or the next removal, finishes the end.
    await stub.end('removed');
    expect(await countIn('scores', guildId)).toBe(0);
    expect(await removeGuild(env, guildId)).toEqual({ erased: 1, remaining: 0 });
  });

  it('a guild with many ended rooms is erased over several runs', async () => {
    const guildId = newId();
    for (let i = 0; i < 3; i += 1) await endedRoom(guildId, newId());
    expect(await removeGuild(env, guildId, { batch: 2 })).toEqual({ erased: 2, remaining: 1 });
    expect(await removeGuild(env, guildId, { batch: 2 })).toEqual({ erased: 1, remaining: 0 });
    expect(await countIn('rooms', guildId)).toBe(0);
  });

  it('a removal that fails halfway is finished by the next run', async () => {
    const [guildId, shared, unreachable] = [newId(), newId(), newId()];
    // Two rooms in one channel share a Room DO; each has its own D1 row.
    await endedRoom(guildId, shared);
    await endedRoom(guildId, shared);
    const left = await endedRoom(guildId, unreachable);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await removeGuild(withFailingRoom(guildId, unreachable, 'erase'), guildId)).toEqual({ erased: 2, remaining: 1 });
      expect(errors.mock.calls.map((args) => args.join(' '))).toEqual([
        `[privacy] a room of removed server ${guildId} could not be erased: room is unreachable`,
      ]);
    } finally {
      errors.mockRestore();
    }
    expect((await left.stub.info()).code).toBe(left.code);
    expect(await removeGuild(env, guildId)).toEqual({ erased: 1, remaining: 0 });
    expect((await left.stub.info()).code).toBeNull();
  });

  it('more rooms than one delete statement takes are removed in one run', async () => {
    const [guildId, channelId] = [newId(), newId()];
    const insert = env.DB.prepare('INSERT INTO rooms (code, guild_id, channel_id, host_user_id, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)');
    const count = CODES_PER_DELETE + 1; // one batch, but more than one DELETE
    await env.DB.batch(Array.from({ length: count }, (_, i) => insert.bind(`many-${guildId}-${i}`, guildId, channelId, 'host-1', i, i + 1)));
    expect(await removeGuild(env, guildId, { batch: count })).toEqual({ erased: count, remaining: 0 });
  });

  it('an open row with no room behind it is closed and removed', async () => {
    const guildId = newId();
    // An open that failed halfway: the D1 row exists, the Room DO was never opened.
    await openRoom(env.DB, { guildId, channelId: newId(), hostUserId: 'host-1', now: Date.now() });
    expect(await removeGuild(env, guildId)).toEqual({ erased: 1, remaining: 0 });
    expect(await countIn('rooms', guildId)).toBe(0);
  });
});

describe('daily purge', () => {
  it('ended rooms are kept', async () => {
    const { stub, code } = await endedRoom(newId(), newId());
    const longAgo = Date.now() - 30 * DAY_MS;
    await env.DB.prepare('UPDATE rooms SET ended_at = ? WHERE code = ?').bind(longAgo, code).run();
    await runInDurableObject(stub, (instance, state) => {
      instance.meta.endedAt = longAgo;
      saveRoom(state.storage.kv, { meta: instance.meta });
    });
    await runDailyPurge();
    expect(await env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first('ended_at')).toBe(longAgo);
    const summary = await runInDurableObject(stub, (instance, state) => state.storage.kv.get('summary'));
    expect(summary.games.map((g) => g.key)).toContain('universities');
    expect((await stub.info()).code).toBe(code);
  });

  it('the daily purge removes old flush records and keeps ended rooms', async () => {
    const now = Date.now();
    const [oldFlush, newFlush, roomCode] = [`flush-${newId()}`, `flush-${newId()}`, `room-${newId()}`];
    const insertFlush = env.DB.prepare('INSERT INTO score_flushes (room_code, seq, applied_at) VALUES (?, ?, ?)');
    await env.DB.batch([insertFlush.bind(oldFlush, 1, now - 8 * DAY_MS), insertFlush.bind(newFlush, 1, now - DAY_MS)]);
    await env.DB.prepare('INSERT INTO rooms (code, guild_id, channel_id, host_user_id, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(roomCode, newId(), newId(), 'host-1', now - 9 * DAY_MS, now - 8 * DAY_MS)
      .run();
    await runDailyPurge();
    const { results } = await env.DB.prepare('SELECT room_code FROM score_flushes WHERE room_code IN (?, ?)').bind(oldFlush, newFlush).all();
    expect(results).toEqual([{ room_code: newFlush }]);
    expect(await env.DB.prepare('SELECT code FROM rooms WHERE code = ?').bind(roomCode).first('code')).toBe(roomCode);
  });
});

describe('READY cleanup', () => {
  // Earlier tests leave many servers in this D1; a test that needs all of them handled lifts the limit.
  const ALL = { limit: Infinity };

  it('cleanup removes guilds missing from READY', async () => {
    const [guildA, guildB, settingsOnly, roomsOnly] = [newId(), newId(), newId(), newId()];
    const notSnowflake = `guild-${newId()}`;
    await seedScores(guildA, { [newId()]: stat('alice', 1) });
    await seedScores(guildB, { [newId()]: stat('bob', 1) });
    await seedScores(notSnowflake, { [newId()]: stat('dev', 1) });
    await setHostRole(env.DB, settingsOnly, newId(), Date.now());
    await endedRoom(roomsOnly, newId());

    const result = await cleanupGuilds(env, { shard: 0, shardCount: 1, presentIds: [guildB], registeredGuildIds: [guildB], ...ALL });
    expect(result.skipped).toBeNull();
    expect(result.remaining).toBe(0);
    expect(result.removed).toEqual(expect.arrayContaining([guildA, settingsOnly, roomsOnly]));
    expect(result.removed).not.toContain(guildB);
    expect(result.removed).not.toContain(notSnowflake);
    expect(await countIn('scores', guildA)).toBe(0);
    expect(await countIn('guild_settings', settingsOnly)).toBe(0);
    expect(await countIn('rooms', roomsOnly)).toBe(0);
    expect(await countIn('scores', guildB)).toBe(1);
    // Test and dev data has IDs shardOf cannot place; they are skipped, not a reason to stop.
    expect(await countIn('scores', notSnowflake)).toBe(1);
  });

  it('a suspicious READY list deletes nothing', async () => {
    const [guildA, guildB, guildC] = [newId(), newId(), newId()];
    await seedScores(guildA, { [newId()]: stat('alice', 1) });
    await seedScores(guildB, { [newId()]: stat('bob', 1) });
    expect(await cleanupGuilds(env, { shard: 0, shardCount: 1, presentIds: [], registeredGuildIds: [guildB] }))
      .toEqual({ removed: [], skipped: 'empty list' });
    expect(await cleanupGuilds(env, { shard: 0, shardCount: 1, presentIds: [guildC], registeredGuildIds: [guildB] }))
      .toEqual({ removed: [], skipped: 'registered guilds missing' });
    expect(await countIn('scores', guildA)).toBe(1);
    expect(await countIn('scores', guildB)).toBe(1);
  });

  it('cleanup only looks at its own shard', async () => {
    const [mine, theirs, present] = [idInShard(0, 2), idInShard(1, 2), idInShard(0, 2)];
    await seedScores(mine, { [newId()]: stat('alice', 1) });
    await seedScores(theirs, { [newId()]: stat('bob', 1) });
    const { removed, skipped } = await cleanupGuilds(env, { shard: 0, shardCount: 2, presentIds: [present], registeredGuildIds: [], ...ALL });
    expect(skipped).toBeNull();
    expect(removed).toContain(mine);
    expect(removed).not.toContain(theirs);
    expect(await countIn('scores', mine)).toBe(0);
    expect(await countIn('scores', theirs)).toBe(1);
  });

  it('a cleanup removes a few servers per run and counts the rest', async () => {
    const present = newId();
    // Start from a D1 where every other server of shard 0 is gone.
    await cleanupGuilds(env, { shard: 0, shardCount: 1, presentIds: [present], registeredGuildIds: [], ...ALL });
    const gone = Array.from({ length: CLEANUP_GUILDS_PER_RUN + 2 }, () => newId());
    for (const guildId of gone) await seedScores(guildId, { [newId()]: stat('alice', 1) });
    const run = () => cleanupGuilds(env, { shard: 0, shardCount: 1, presentIds: [present], registeredGuildIds: [] });
    const first = await run();
    expect(first).toMatchObject({ remaining: 2, skipped: null });
    expect(first.removed).toHaveLength(CLEANUP_GUILDS_PER_RUN);
    const second = await run();
    expect(second).toMatchObject({ remaining: 0, skipped: null });
    expect([...first.removed, ...second.removed].sort()).toEqual([...gone].sort());
    for (const guildId of gone) expect(await countIn('scores', guildId)).toBe(0);
  });

  it('servers left over from earlier runs do not keep the others waiting', async () => {
    const present = newId();
    const everyOther = { shard: 0, shardCount: 1, presentIds: [present], registeredGuildIds: [] };
    // Start from a D1 where every other server of shard 0 is gone.
    await cleanupGuilds(env, { ...everyOther, ...ALL });
    // The first servers each have a room that cannot end, so removing one always leaves a record.
    const stuck = [];
    for (let i = 0; i < CLEANUP_GUILDS_PER_RUN; i += 1) {
      const guildId = newId();
      const { channelId } = await openTestRoom(guildId, newId());
      stuck.push([guildId, channelId]);
    }
    const later = [newId(), newId()];
    for (const guildId of later) await endedRoom(guildId, newId());
    // random picks where a run starts in the sorted list of servers.
    const run = (start) => cleanupGuilds(withFailingEnds(stuck), { ...everyOther, random: () => start });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // A run from the first server reaches only the stuck ones, and they count as remaining.
      expect(await run(0)).toEqual({ removed: [], remaining: CLEANUP_GUILDS_PER_RUN + later.length, skipped: null });
      // A run that starts further on reaches the servers behind them.
      const second = await run(0.75);
      expect([...second.removed].sort()).toEqual([...later].sort());
      expect(second.remaining).toBe(CLEANUP_GUILDS_PER_RUN);
    } finally {
      errors.mockRestore();
      // The stuck rooms end in a cleanup that can reach them.
      await cleanupGuilds(env, { ...everyOther, ...ALL });
    }
    for (const guildId of [...later, ...stuck.map(([guildId]) => guildId)]) expect(await countIn('rooms', guildId)).toBe(0);
  });
});
