import { env } from 'cloudflare:workers';
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecorder, devRecorder } from '../../worker/discord.js';
import { RANK_SIZE } from '../../worker/limits.js';
import { openRoom, roomName } from '../../worker/registry.js';
import { saveRoom } from '../../worker/roomstore.js';
import { resetCommand } from '../../worker/scorecommands.js';
import { applyScoreBatch, topAllScores, topRepeatScores, topScores } from '../../worker/scores.js';
import { allGamesLeaderboardText, leaderboardFromRows } from '../../worker/texts.js';
import { applySchema } from './helpers.js';
import { command, interact, setupInteractions } from './interact.js';

const MANAGE_SERVER = '32';
const NO_MANAGE_SERVER = '16';
const NEED_MANAGE_SERVER = 'Only members with Manage Server permission can reset scores.';

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
});
beforeEach(() => devRecorder.clear());

const calls = (method) => devRecorder.calls.filter((c) => c.method === method);
const edits = () => calls('editOriginal').map((c) => c.args[1].content);
const gameOption = (value) => [{ name: 'game', type: 3, value }];

const stat = (name, points, repeats = 0) => ({ name, points, correct: points, attempts: points + repeats, repeats });
let seeded = 0;

/** Write scores straight into D1 as one room flush: games is { <game>: { <userId>: stats } }. */
async function seed(guildId, games) {
  seeded += 1;
  await applyScoreBatch(env.DB, { roomCode: `seed-${seeded}`, guildId, seq: 1, games, now: Date.now() });
}

const allRows = (guildId) => env.DB.prepare('SELECT game, user_id FROM scores WHERE guild_id = ? ORDER BY game, user_id').bind(guildId).all()
  .then((r) => r.results);

describe('/rank', () => {
  it("rank shows this server's board", async () => {
    await seed('g-rank-a', { universities: { u1: stat('alice', 3, 2), u2: stat('bob', 1) } });
    await seed('g-rank-b', { universities: { u9: stat('mallory', 9) } });
    const res = await interact(command('rank', { guildId: 'g-rank-a', channelId: 'c-rank', options: gameOption('universities') }));
    const json = await res.json();
    expect(json.type).toBe(5);
    expect(json.data.flags).not.toBe(64);
    const top = await topScores(env.DB, 'g-rank-a', 'universities', RANK_SIZE);
    const repeats = await topRepeatScores(env.DB, 'g-rank-a', 'universities', RANK_SIZE);
    expect(repeats).toHaveLength(1);
    expect(edits()).toEqual([leaderboardFromRows('universities', top, repeats)]);
    expect(edits()[0]).not.toContain('mallory');
  });

  it('rank all adds up the games', async () => {
    await seed('g-rank-all', { universities: { u1: stat('alice', 3) }, livehouses: { u1: stat('alice', 2), u2: stat('bob', 1) } });
    const res = await interact(command('rank', { guildId: 'g-rank-all', channelId: 'c-rank', options: gameOption('all') }));
    expect((await res.json()).type).toBe(5);
    expect(edits()[0].startsWith('All games leaderboard')).toBe(true);
    expect(edits()[0]).toContain(' 1. alice  5 pts');
    expect(edits()).toEqual([allGamesLeaderboardText(await topAllScores(env.DB, 'g-rank-all', RANK_SIZE))]);
  });

  it("rank without a game uses this channel's room, or all", async () => {
    const guildId = 'g-rank-default';
    const channelId = 'c-rank-default';
    await seed(guildId, { livehouses: { u1: stat('alice', 2) } });
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host', now: Date.now() });
    await env.ROOM.getByName(roomName(guildId, channelId)).open({
      code, guildId, channelId, hostUserId: 'host', game: 'livehouses', now: Date.now(),
    });
    await interact(command('rank', { guildId, channelId }));
    expect(edits()[0].startsWith('Taiwan live houses leaderboard\n')).toBe(true);

    devRecorder.clear();
    await interact(command('rank', { guildId, channelId: 'c-rank-elsewhere' }));
    expect(edits()[0].startsWith('All games leaderboard\n')).toBe(true);
  });

  it('rank with no scores says so', async () => {
    await interact(command('rank', { guildId: 'g-rank-empty', channelId: 'c-rank', options: gameOption('festivals') }));
    expect(edits()[0]).toContain('No correct answers yet.');
  });
});

describe('/reset', () => {
  it('reset needs manage server', async () => {
    const guildId = 'g-reset-perm';
    await seed(guildId, { universities: { u1: stat('alice', 3) } });
    const before = await allRows(guildId);
    const res = await interact(command('reset', {
      guildId, channelId: 'c-reset', permissions: NO_MANAGE_SERVER, options: gameOption('all'),
    }));
    const json = await res.json();
    expect(json.type).toBe(4);
    expect(json.data.flags).toBe(64);
    expect(json.data.content).toBe(NEED_MANAGE_SERVER);
    expect(await allRows(guildId)).toEqual(before);
    expect(before).toHaveLength(1);
  });

  it('reset clears one game in this server only', async () => {
    const mine = 'g-reset-a';
    const other = 'g-reset-b';
    await seed(mine, { universities: { u1: stat('alice', 3) }, livehouses: { u1: stat('alice', 2) } });
    await seed(other, { universities: { u1: stat('alice', 4) } });
    const res = await interact(command('reset', {
      guildId: mine, channelId: 'c-reset', permissions: MANAGE_SERVER, options: gameOption('universities'),
    }));
    const json = await res.json();
    expect(json.type).toBe(5);
    expect(json.data.flags).not.toBe(64);
    expect(edits()).toEqual(['Scores for Taiwan universities have been reset.']);
    expect(await allRows(mine)).toEqual([{ game: 'livehouses', user_id: 'u1' }]);
    expect(await allRows(other)).toEqual([{ game: 'universities', user_id: 'u1' }]);
  });

  it('reset all announces every game', async () => {
    const guildId = 'g-reset-all';
    await seed(guildId, { universities: { u1: stat('alice', 3) }, festivals: { u1: stat('alice', 1) } });
    await interact(command('reset', { guildId, channelId: 'c-reset', permissions: '8', options: gameOption('all') }));
    expect(edits()).toEqual(['Scores for every game have been reset.']);
    expect(await allRows(guildId)).toEqual([]);
  });

  it('a reset that cannot reach a room says so and still clears D1', async () => {
    const guildId = 'g-reset-partial';
    await seed(guildId, { universities: { u1: stat('alice', 3) } });
    await openRoom(env.DB, { guildId, channelId: 'c-reset-partial', hostUserId: 'host', now: Date.now() });
    const ROOM = {
      getByName: () => ({
        dropPendingScores: async () => {
          throw new Error('room is unreachable');
        },
      }),
    };
    const discord = createRecorder();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const interaction = { guild_id: guildId, token: 't', data: { name: 'reset', options: gameOption('all') } };
      await resetCommand({ env: { ...env, ROOM }, discord, interaction });
      expect(errors.mock.calls.map((args) => args.join(' '))).toEqual([
        "reset could not clear a room's pending scores: room is unreachable",
      ]);
    } finally {
      errors.mockRestore();
    }
    expect(discord.calls.map((c) => c.args[1].content)).toEqual([
      'Scores for every game have been reset. A running room may still add a few points from before the reset.',
    ]);
    expect(await allRows(guildId)).toEqual([]);
  });

  it('reset drops the scores a running room has not written yet', async () => {
    const guildId = 'g-reset-room';
    const channelId = 'c-reset-room';
    const { code } = await openRoom(env.DB, { guildId, channelId, hostUserId: 'host', now: Date.now() });
    const stub = env.ROOM.getByName(roomName(guildId, channelId));
    await stub.open({ code, guildId, channelId, hostUserId: 'host', game: 'universities', now: Date.now() });
    const answer = await stub.chatMessage({ messageId: 'm1', guildId, channelId, authorId: 'u1', name: 'alice', content: '臺大' });
    expect(answer.statuses).toEqual(['correct']);

    await interact(command('reset', { guildId, channelId, permissions: MANAGE_SERVER, options: gameOption('all') }));
    expect(edits()).toEqual(['Scores for every game have been reset.']);

    // The room's flush timer fires after the reset: nothing is left to write.
    await runInDurableObject(stub, (instance, state) => {
      instance.scores.dueAt = Date.now() - 1000;
      saveRoom(state.storage.kv, { scores: instance.scores });
    });
    await runDurableObjectAlarm(stub);
    expect(await topAllScores(env.DB, guildId, RANK_SIZE)).toEqual([]);
  });
});
