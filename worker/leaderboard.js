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

/** The same answer for LEADERBOARD_CACHE_MS, so a busy page does not read D1 on every request. */
export async function cachedLeaderboard(db, now) {
  if (cached !== null && now >= cached.at && now - cached.at < LEADERBOARD_CACHE_MS) return cached.data;
  const data = await leaderboardData(db, now);
  cached = { at: now, data };
  return data;
}

/** For tests. */
export function resetLeaderboardCache() {
  cached = null;
}