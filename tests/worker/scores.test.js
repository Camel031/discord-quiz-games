import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyScoreBatch,
  deleteGuildScores,
  deleteUserScores,
  purgeScoreFlushes,
  resetScores,
  topAllScores,
  topRepeatScores,
  topScores,
} from '../../worker/scores.js';
import { applySchema } from './helpers.js';

beforeAll(() => applySchema(env.DB));

const stats = (name, points, correct, attempts, repeats = 0) => ({ name, points, correct, attempts, repeats });
const batch = (guildId, roomCode, seq, games, now = 1000) =>
  applyScoreBatch(env.DB, { roomCode, guildId, seq, games, now });
const count = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).first()).n;

describe('score batches', () => {
  it('a batch adds to the stored totals', async () => {
    const g = 'g-add';
    await batch(g, 'r-add', 1, { universities: { u1: stats('A', 2, 2, 3, 1) } });
    await batch(g, 'r-add', 2, { universities: { u1: stats('A2', 1, 1, 1, 0) } });
    expect(await topScores(env.DB, g, 'universities', 10)).toEqual([
      { userId: 'u1', name: 'A2', points: 3, correct: 3, attempts: 4, repeats: 1 },
    ]);
  });

  it('a batch applied twice counts once', async () => {
    const g = 'g-twice';
    const games = { universities: { u1: stats('A', 2, 2, 3) } };
    expect(await batch(g, 'r-twice', 1, games)).toBe('applied');
    expect(await batch(g, 'r-twice', 1, games)).toBe('duplicate');
    const [row] = await topScores(env.DB, g, 'universities', 10);
    expect(row.points).toBe(2);
  });

  it('an empty batch writes nothing', async () => {
    expect(await batch('g-empty', 'r-empty', 1, { universities: {} })).toBe('applied');
    expect(await count('SELECT COUNT(*) AS n FROM score_flushes WHERE room_code = ?', 'r-empty')).toBe(0);
  });

  it('a failed batch writes nothing', async () => {
    const g = 'g-fail';
    const games = { universities: { u1: stats('A', 1, 1, 1), u2: { ...stats('B', 1, 1, 1), name: null } } };
    await expect(batch(g, 'r-fail', 1, games)).rejects.toThrow();
    expect(await count('SELECT COUNT(*) AS n FROM score_flushes WHERE room_code = ? AND seq = 1', 'r-fail')).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM scores WHERE guild_id = ?', g)).toBe(0);
  });

  it('global points are capped per player, game and day', async () => {
    const g = 'g-cap';
    const games = { universities: { 'cap-u1': stats('A', 70, 70, 70) } };
    const globalRows = [{ userId: 'cap-u1', game: 'universities', points: 70, correct: 70 }];
    const write = (seq, day, now, rows = globalRows) =>
      applyScoreBatch(env.DB, { roomCode: 'r-cap', guildId: g, seq, games, globalRows: rows, day, now });
    expect(await write(1, '2026-12-10', 1000)).toBe('applied');
    expect(await write(2, '2026-12-10', 2000)).toBe('applied');
    // Another day and another game have caps of their own; a duplicate batch adds nothing.
    await write(3, '2026-12-11', 3000, [...globalRows, { userId: 'cap-u1', game: 'festivals', points: 130, correct: 3 }]);
    expect(await write(3, '2026-12-11', 3000)).toBe('duplicate');
    const { results } = await env.DB
      .prepare("SELECT game, day, points, correct, updated_at FROM global_scores WHERE user_id = 'cap-u1' ORDER BY day, game")
      .all();
    expect(results).toEqual([
      { game: 'universities', day: '2026-12-10', points: 100, correct: 140, updated_at: 2000 },
      { game: 'festivals', day: '2026-12-11', points: 100, correct: 3, updated_at: 3000 },
      { game: 'universities', day: '2026-12-11', points: 70, correct: 70, updated_at: 3000 },
    ]);
    // The server's own board has no cap.
    expect((await topScores(env.DB, g, 'universities', 10))[0].points).toBe(210);
  });

  it('global_totals equals the sums of global_scores after capped and retried batches', async () => {
    const write = (seq, day, rows) =>
      applyScoreBatch(env.DB, { roomCode: 'r-totals', guildId: 'g-totals', seq, games: {}, globalRows: rows, day, now: seq });
    const row = (userId, game, points, correct) => ({ userId, game, points, correct });
    await write(1, '2026-12-10', [row('tot-a', 'universities', 70, 7), row('tot-b', 'festivals', 5, 1)]);
    await write(2, '2026-12-10', [row('tot-a', 'universities', 70, 7), row('tot-a', 'festivals', 30, 2)]);
    await write(3, '2026-12-11', [row('tot-a', 'universities', 150, 1)]);
    expect(await write(3, '2026-12-11', [row('tot-a', 'universities', 150, 1)])).toBe('duplicate');
    // Two rows of one player and game in one batch also stop at the cap.
    await write(4, '2026-12-12', [row('tot-b', 'livehouses', 80, 1), row('tot-b', 'livehouses', 80, 1)]);
    const query = (sql) => env.DB.prepare(sql).all().then((r) => r.results);
    const sums = await query(`SELECT user_id, game, SUM(points) AS points, SUM(correct) AS correct FROM global_scores
      WHERE user_id LIKE 'tot-%' GROUP BY user_id, game`);
    const allSums = await query(`SELECT user_id, 'all' AS game, SUM(points) AS points, SUM(correct) AS correct FROM global_scores
      WHERE user_id LIKE 'tot-%' GROUP BY user_id`);
    const totals = await query("SELECT user_id, game, points, correct FROM global_totals WHERE user_id LIKE 'tot-%'");
    const order = (a, b) => (a.user_id + a.game).localeCompare(b.user_id + b.game);
    expect([...totals].sort(order)).toEqual([...sums, ...allSums].sort(order));
    expect(totals.find((t) => t.user_id === 'tot-a' && t.game === 'all').points).toBe(100 + 30 + 100);
  });

  it('a batch of 150 players fits', async () => {
    const players = {};
    for (let i = 0; i < 150; i++) players[`p${i}`] = stats(`P${i}`, 1, 1, 1);
    expect(await batch('g-150', 'r-150', 1, { universities: players })).toBe('applied');
    expect(await count('SELECT COUNT(*) AS n FROM scores WHERE guild_id = ?', 'g-150')).toBe(150);
  });
});

describe('score queries', () => {
  it('scores are kept per server', async () => {
    await batch('g-srvA', 'r-srv', 1, { universities: { u1: stats('A', 2, 2, 2) } });
    await batch('g-srvB', 'r-srv', 2, { universities: { u1: stats('B', 7, 7, 7) } });
    const rows = await topScores(env.DB, 'g-srvA', 'universities', 10);
    expect(rows).toEqual([{ userId: 'u1', name: 'A', points: 2, correct: 2, attempts: 2, repeats: 0 }]);
  });

  it('top lists follow the scores.py order', async () => {
    const g = 'g-top';
    await batch(g, 'r-top', 1, {
      universities: {
        a: stats('a', 5, 2, 4),
        b: stats('b', 5, 3, 9),
        c: stats('c', 5, 3, 5),
        d: stats('d', 9, 1, 1),
        z: stats('z', 0, 0, 3),
      },
    });
    const names = async (n) => (await topScores(env.DB, g, 'universities', n)).map((r) => r.name);
    expect(await names(10)).toEqual(['d', 'c', 'b', 'a']);
    expect(await names(2)).toEqual(['d', 'c']);
  });

  it('repeat list', async () => {
    const g = 'g-rep';
    await batch(g, 'r-rep', 1, {
      universities: { a: stats('a', 1, 1, 1, 1), b: stats('b', 0, 0, 4, 3), c: stats('c', 2, 2, 2, 0) },
    });
    const rows = await topRepeatScores(env.DB, g, 'universities', 10);
    expect(rows.map((r) => [r.name, r.repeats])).toEqual([['b', 3], ['a', 1]]);
  });

  it('all games totals', async () => {
    const g = 'g-all';
    await batch(g, 'r-all', 1, { universities: { u1: stats('Old', 2, 1, 2, 1) } }, 1000);
    await batch(g, 'r-all', 2, { festivals: { u1: stats('New', 3, 2, 3, 0), u2: stats('Two', 1, 1, 1, 0) } }, 2000);
    expect(await topAllScores(env.DB, g, 10)).toEqual([
      { userId: 'u1', name: 'New', points: 5, correct: 3, attempts: 5, repeats: 1 },
      { userId: 'u2', name: 'Two', points: 1, correct: 1, attempts: 1, repeats: 0 },
    ]);
    expect(await topAllScores(env.DB, g, 1)).toHaveLength(1);
  });
});

describe('score cleanup', () => {
  it('reset clears one game or all, in one server only', async () => {
    const [a, b] = ['g-rst-a', 'g-rst-b'];
    const games = { universities: { u1: stats('A', 1, 1, 1), u2: stats('B', 1, 1, 1) }, festivals: { u1: stats('A', 1, 1, 1) } };
    await batch(a, 'r-rst', 1, games);
    await batch(b, 'r-rst', 2, games);
    expect(await resetScores(env.DB, a, 'universities')).toBe(2);
    expect(await topScores(env.DB, a, 'universities', 10)).toEqual([]);
    expect(await topScores(env.DB, a, 'festivals', 10)).toHaveLength(1);
    expect(await resetScores(env.DB, a, null)).toBe(1);
    expect(await resetScores(env.DB, a)).toBe(0);
    expect(await topScores(env.DB, b, 'universities', 10)).toHaveLength(2);
    expect(await topScores(env.DB, b, 'festivals', 10)).toHaveLength(1);
  });

  it('deleting a user or a server', async () => {
    const [a, b] = ['g-del-a', 'g-del-b'];
    const games = { universities: { gone: stats('G', 1, 1, 1), stay: stats('S', 1, 1, 1) } };
    await batch(a, 'r-del', 1, games);
    await batch(b, 'r-del', 2, games);
    await deleteUserScores(env.DB, 'gone');
    expect(await count('SELECT COUNT(*) AS n FROM scores WHERE user_id = ?', 'gone')).toBe(0);
    expect((await topScores(env.DB, a, 'universities', 10)).map((r) => r.userId)).toEqual(['stay']);
    await deleteGuildScores(env.DB, b);
    expect(await count('SELECT COUNT(*) AS n FROM scores WHERE guild_id = ?', b)).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM scores WHERE guild_id = ?', a)).toBe(1);
  });

  it('old flush records are purged', async () => {
    await batch('g-purge', 'r-purge', 1, { universities: { u1: stats('A', 1, 1, 1) } }, 100);
    await batch('g-purge', 'r-purge', 2, { universities: { u1: stats('A', 1, 1, 1) } }, 200);
    await purgeScoreFlushes(env.DB, 200);
    const left = await env.DB.prepare('SELECT seq FROM score_flushes WHERE room_code = ?').bind('r-purge').all();
    expect(left.results.map((r) => r.seq)).toEqual([2]);
  });
});
