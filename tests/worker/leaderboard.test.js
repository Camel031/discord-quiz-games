import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../../worker/index.js';
import { devRecorder } from '../../worker/discord.js';
import { cachedLeaderboard, leaderboardData, resetLeaderboardCache } from '../../worker/leaderboard.js';
import { setProfile } from '../../worker/profiles.js';
import { ALL_GAMES, GLOBAL_BOARD_SQL, applyScoreBatch } from '../../worker/scores.js';
import { applySchema } from './helpers.js';
import { command, interact, setupInteractions } from './interact.js';

const ORIGIN = 'https://quiz.example';

/** A query plan line that reads a whole table: a SCAN with no index. */
const isFullScan = (detail) => /^SCAN /.test(detail) && !/ USING (COVERING )?INDEX /.test(detail);

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
});
beforeEach(() => {
  devRecorder.clear();
  resetLeaderboardCache();
});

const get = (path) => worker.fetch(new Request(ORIGIN + path), env, { waitUntil() {}, passThroughOnException() {} });
// Points go in through applyScoreBatch, as a room writes them, so global_totals follows.
let flushSeq = 0;
const addPoints = (userId, game, points, correct = points) => {
  flushSeq += 1;
  return applyScoreBatch(env.DB, {
    roomCode: 'lb-seed', guildId: 'g-lb-seed', seq: flushSeq, games: {},
    globalRows: [{ userId, game, points, correct }], day: '2026-12-18', now: Date.now(),
  });
};

describe('/api/leaderboard', () => {
  it('only public players are listed, without ids', async () => {
    await setProfile(env.DB, 'lb-user-public', { isPublic: true, displayName: 'Pia' }, 1);
    await setProfile(env.DB, 'lb-user-private', { isPublic: false, displayName: 'Hidden' }, 1);
    await addPoints('lb-user-public', 'universities', 7, 3);
    await addPoints('lb-user-public', 'livehouses', 2, 1);
    await addPoints('lb-user-private', 'universities', 90);
    await addPoints('lb-user-nobody', 'universities', 80);

    const res = await get('/api/leaderboard');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    const data = JSON.parse(text);
    expect(data.total.rows).toEqual([{ name: 'Pia', points: 9, correct: 4 }]);
    expect(data.games.map((g) => g.key)).toEqual(['universities', 'livehouses', 'festivals']);
    expect(data.games[0].rows).toEqual([{ name: 'Pia', points: 7, correct: 3 }]);
    expect(data.games[2].rows).toEqual([]);
    expect(typeof data.updatedAt).toBe('number');
    for (const id of ['lb-user-public', 'lb-user-private', 'lb-user-nobody']) expect(text).not.toContain(id);
    expect(text).not.toContain('Hidden');
  });

  it('private players drop off the board', async () => {
    await setProfile(env.DB, 'lb-drop', { isPublic: true, displayName: 'Dropper' }, 1);
    await addPoints('lb-drop', 'festivals', 5);
    expect((await leaderboardData(env.DB, Date.now())).total.rows.map((r) => r.name)).toContain('Dropper');
    await setProfile(env.DB, 'lb-drop', { isPublic: false, displayName: 'Dropper' }, 2);
    expect((await leaderboardData(env.DB, Date.now())).total.rows.map((r) => r.name)).not.toContain('Dropper');
  });

  it('the answer is cached for a short while', async () => {
    await setProfile(env.DB, 'lb-cache', { isPublic: true, displayName: 'Cacher' }, 1);
    await addPoints('lb-cache', 'universities', 4);
    const first = await cachedLeaderboard(env.DB, 1_000_000);
    await setProfile(env.DB, 'lb-cache', { isPublic: false, displayName: 'Cacher' }, 2);
    expect(await cachedLeaderboard(env.DB, 1_000_001)).toBe(first);
    const later = await cachedLeaderboard(env.DB, 1_000_000 + 10 * 60_000);
    expect(later.total.rows.map((r) => r.name)).not.toContain('Cacher');
  });

  // Ruling P-B21: only a finished read is kept, never a promise.
  it('a read that never settles does not hold up the requests after it', async () => {
    const stuck = { prepare: () => ({ bind: () => ({ all: () => new Promise(() => {}) }) }) };
    void cachedLeaderboard(stuck, 5_000_000);
    const late = new Promise((resolve) => {
      setTimeout(() => resolve('still waiting'), 2000);
    });
    const next = await Promise.race([cachedLeaderboard(env.DB, 5_000_001), late]);
    expect(next).not.toBe('still waiting');
    expect(next.total.rows).toBeInstanceOf(Array);
    // The finished read is the one kept.
    expect(await cachedLeaderboard(env.DB, 5_000_002)).toBe(next);
  });

  it('a failed read is not cached', async () => {
    const broken = { prepare: () => { throw new Error('D1 is down'); } };
    await expect(cachedLeaderboard(broken, 6_000_000)).rejects.toThrow('D1 is down');
    expect((await cachedLeaderboard(env.DB, 6_000_001)).total.rows).toBeDefined();
  });

  it('the board queries use the totals index without scanning global_scores', async () => {
    for (const game of [ALL_GAMES, 'universities']) {
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${GLOBAL_BOARD_SQL}`).bind(game, 10).all();
      const details = plan.results.map((r) => r.detail);
      expect(details.join('\n')).toContain('global_totals_board');
      expect(details.filter(isFullScan)).toEqual([]);
      expect(details.join('\n')).not.toContain('global_scores');
      expect(details.join('\n')).not.toContain('USE TEMP B-TREE');
    }
  });

  it('the full scan check knows both forms of SQLite plan lines', () => {
    // Older SQLite names the table ("SCAN TABLE x AS y"), newer the alias alone ("SCAN y").
    for (const line of ['SCAN TABLE global_scores', 'SCAN TABLE global_scores AS g', 'SCAN g', 'SCAN t']) {
      expect(isFullScan(line), line).toBe(true);
    }
    for (const line of [
      'SCAN t USING INDEX global_totals_board',
      'SCAN TABLE global_totals AS t USING COVERING INDEX global_totals_board',
      'SEARCH p USING INTEGER PRIMARY KEY (rowid=?)',
      'SEARCH TABLE profiles AS p USING INDEX sqlite_autoindex_profiles_1 (user_id=?)',
    ]) {
      expect(isFullScan(line), line).toBe(false);
    }
  });

  it('other api paths are 404', async () => {
    expect((await get('/api/nope')).status).toBe(404);
  });
});

describe('/rank global', () => {
  it('rank global replies with the boards', async () => {
    await setProfile(env.DB, 'lb-rank', { isPublic: true, displayName: 'Rita' }, 1);
    await addPoints('lb-rank', 'universities', 6, 6);
    const res = await interact(command('rank', { guildId: 'g-lb', channelId: 'c-lb', options: [{ name: 'game', type: 3, value: 'global' }] }));
    expect((await res.json()).type).toBe(5);
    const edits = devRecorder.calls.filter((c) => c.method === 'editOriginal').map((c) => c.args[1].content);
    const follows = devRecorder.calls.filter((c) => c.method === 'followUp').map((c) => c.args[1].content);
    const all = [...edits, ...follows];
    expect(all.length).toBeGreaterThanOrEqual(1);
    expect(edits[0].startsWith('Cross-server leaderboard: all games')).toBe(true);
    expect(all.join('\n')).toMatch(/\d+\. Rita {2}6 pts {2}\(6 correct\)/);
    expect(all.join('\n')).toContain('Cross-server leaderboard: Taiwan universities');
    expect(all.join('\n')).not.toContain('lb-rank');
  });
});
