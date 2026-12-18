import { GLOBAL_DAILY_CAP_PER_GAME } from './limits.js';

/**
 * Per-server score totals in D1 (tables in migrations/0002_scores.sql), and the cross-server
 * leaderboard's points per player, game and day (global_scores, migrations/0005_lobby_leaderboard.sql).
 */

const UPSERT = `INSERT INTO scores (guild_id, game, user_id, name, points, correct, attempts, repeats, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (guild_id, game, user_id) DO UPDATE SET
  name = excluded.name,
  points = points + excluded.points,
  correct = correct + excluded.correct,
  attempts = attempts + excluded.attempts,
  repeats = repeats + excluded.repeats,
  updated_at = excluded.updated_at`;

// Both MINs keep a player's points of one game and day at GLOBAL_DAILY_CAP_PER_GAME.
const GLOBAL_UPSERT = `INSERT INTO global_scores (user_id, game, day, points, correct, updated_at)
VALUES (?, ?, ?, MIN(?, ?), ?, ?)
ON CONFLICT (user_id, game, day) DO UPDATE SET
  points = MIN(?, points + excluded.points),
  correct = correct + excluded.correct,
  updated_at = excluded.updated_at`;

export const ALL_GAMES = 'all';

// The leaderboard's running totals per player and game, and over all games (game 'all'); the board
// reads these instead of summing global_scores. The added points are the part of the row's points that
// still fits under the day's cap, read before GLOBAL_UPSERT changes the row.
const TOTALS_UPSERT = `INSERT INTO global_totals (user_id, game, points, correct, updated_at)
VALUES (?, ?, MAX(0, MIN(?, ? - COALESCE((SELECT points FROM global_scores WHERE user_id = ? AND game = ? AND day = ?), 0))), ?, ?)
ON CONFLICT (user_id, game) DO UPDATE SET
  points = points + excluded.points,
  correct = correct + excluded.correct,
  updated_at = excluded.updated_at`;

const ROW_COLUMNS = 'user_id, name, points, correct, attempts, repeats';

const toRow = (r) => ({
  userId: r.user_id,
  name: r.name,
  points: r.points,
  correct: r.correct,
  attempts: r.attempts,
  repeats: r.repeats,
});

/**
 * Add one flush of a room's tally ({ <game>: { <userId>: stats } }) to the stored totals, and its
 * globalRows ([{ userId, game, points, correct }]) to the leaderboard's day.
 * The flush marker and every row go in one batch (one transaction), so a flush lands entirely or
 * not at all. Returns 'duplicate' when this (roomCode, seq) was already applied.
 */
export async function applyScoreBatch(db, { roomCode, guildId, seq, games, globalRows = [], day = null, now }) {
  const upserts = [];
  for (const [game, players] of Object.entries(games)) {
    for (const [userId, s] of Object.entries(players)) {
      upserts.push(
        db.prepare(UPSERT).bind(guildId, game, userId, s.name, s.points, s.correct, s.attempts, s.repeats, now),
      );
    }
  }
  for (const { userId, game, points, correct } of globalRows) {
    const cap = GLOBAL_DAILY_CAP_PER_GAME;
    for (const totalsGame of [game, ALL_GAMES]) {
      upserts.push(db.prepare(TOTALS_UPSERT).bind(userId, totalsGame, points, cap, userId, game, day, correct, now));
    }
    upserts.push(db.prepare(GLOBAL_UPSERT).bind(userId, game, day, cap, points, correct, now, cap));
  }
  if (upserts.length === 0) return 'applied';
  const marker = db
    .prepare('INSERT INTO score_flushes (room_code, seq, applied_at) VALUES (?, ?, ?)')
    .bind(roomCode, seq, now);
  try {
    await db.batch([marker, ...upserts]);
  } catch (err) {
    const seen = await db
      .prepare('SELECT 1 AS found FROM score_flushes WHERE room_code = ? AND seq = ?')
      .bind(roomCode, seq)
      .first();
    if (seen) return 'duplicate';
    throw err;
  }
  return 'applied';
}

async function queryRows(db, sql, ...args) {
  const { results } = await db.prepare(sql).bind(...args).all();
  return results.map(toRow);
}

/** Best players of one game in one server, in the order of scores.py's _rank. */
export function topScores(db, guildId, game, n) {
  return queryRows(
    db,
    `SELECT ${ROW_COLUMNS} FROM scores WHERE guild_id = ? AND game = ? AND points > 0
     ORDER BY points DESC, correct DESC, attempts ASC, user_id LIMIT ?`,
    guildId,
    game,
    n,
  );
}

/** Players who most often guessed something already unlocked. */
export function topRepeatScores(db, guildId, game, n) {
  return queryRows(
    db,
    `SELECT ${ROW_COLUMNS} FROM scores WHERE guild_id = ? AND game = ? AND repeats > 0
     ORDER BY repeats DESC, user_id LIMIT ?`,
    guildId,
    game,
    n,
  );
}

/** Totals over all games; the name comes from the most recently updated row (SQLite bare column with MAX). */
export function topAllScores(db, guildId, n) {
  return queryRows(
    db,
    `SELECT user_id, name, MAX(updated_at) AS last_update,
       SUM(points) AS points, SUM(correct) AS correct, SUM(attempts) AS attempts, SUM(repeats) AS repeats
     FROM scores WHERE guild_id = ? GROUP BY user_id HAVING SUM(points) > 0
     ORDER BY points DESC, correct DESC, attempts ASC, user_id LIMIT ?`,
    guildId,
    n,
  );
}

/** The board query of topGlobalScores, bound with (game, n); exported for its query plan test. */
export const GLOBAL_BOARD_SQL = `SELECT p.display_name AS name, t.points AS points, t.correct AS correct
       FROM global_totals t JOIN profiles p ON p.user_id = t.user_id
       WHERE t.game = ? AND p.public = 1 AND t.points > 0
       ORDER BY t.points DESC, t.correct DESC, t.user_id LIMIT ?`;

/**
 * The cross-server leaderboard: public players only, from the running totals, for one game or (game
 * null) every game. Returns [{ name, points, correct }] with the profile's display name and no user ID.
 */
export async function topGlobalScores(db, game, n) {
  const { results } = await db.prepare(GLOBAL_BOARD_SQL).bind(game ?? ALL_GAMES, n).all();
  return results.map((r) => ({ name: r.name, points: r.points, correct: r.correct }));
}

/** Delete one game's scores in a server, or every game's when game is null. Returns the rows deleted. */
export async function resetScores(db, guildId, game = null) {
  const stmt =
    game === null
      ? db.prepare('DELETE FROM scores WHERE guild_id = ?').bind(guildId)
      : db.prepare('DELETE FROM scores WHERE guild_id = ? AND game = ?').bind(guildId, game);
  return (await stmt.run()).meta.changes;
}

export async function deleteUserScores(db, userId) {
  await db.prepare('DELETE FROM scores WHERE user_id = ?').bind(userId).run();
}

export async function deleteGuildScores(db, guildId) {
  await db.prepare('DELETE FROM scores WHERE guild_id = ?').bind(guildId).run();
}

/** Every server that has scores. */
export async function listScoreGuildIds(db) {
  const { results } = await db.prepare('SELECT DISTINCT guild_id FROM scores').all();
  return results.map((row) => row.guild_id);
}

/** Forget flush markers applied before the given time. */
export async function purgeScoreFlushes(db, before) {
  await db.prepare('DELETE FROM score_flushes WHERE applied_at < ?').bind(before).run();
}
