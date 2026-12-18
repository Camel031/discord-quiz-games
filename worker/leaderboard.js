import { GAMES } from './games.js';
import { LEADERBOARD_CACHE_MS, RANK_SIZE } from './limits.js';
import { topGlobalScores } from './scores.js';

/** The cross-server leaderboard shown on /leaderboard/ and by /rank global; titles are for the page. */

const TOTAL_TITLE = '全部遊戲總分';

/** { updatedAt, total: { title, rows }, games: [{ key, title, rows }] }; rows are { name, points, correct }. */
export async function leaderboardData(db, now) {
  const [total, ...perGame] = await Promise.all([
    topGlobalScores(db, null, RANK_SIZE),
    ...GAMES.map((game) => topGlobalScores(db, game.key, RANK_SIZE)),
  ]);
  return {
    updatedAt: now,
    total: { title: TOTAL_TITLE, rows: total },
    games: GAMES.map((game, i) => ({ key: game.key, title: game.title, rows: perGame[i] })),
  };
}

let cached = null;
let pending = null;

/**
 * The same answer for LEADERBOARD_CACHE_MS, so a busy page does not read D1 on every request.
 * Requests that arrive during a read share it; a failed read is not kept.
 */
export function cachedLeaderboard(db, now) {
  if (cached !== null && now >= cached.at && now - cached.at < LEADERBOARD_CACHE_MS) return Promise.resolve(cached.data);
  if (pending === null) {
    pending = leaderboardData(db, now)
      .then((data) => {
        cached = { at: now, data };
        return data;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** For tests. */
export function resetLeaderboardCache() {
  cached = null;
  pending = null;
}
