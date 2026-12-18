import { GLOBAL_DAY_OFFSET_MS, GLOBAL_MIN_PLAYERS } from './limits.js';

/**
 * What one room gives to the cross-server leaderboard, stored with the room as plain JSON:
 * { players, qualified, credited }
 * - players: the user IDs that answered correctly in the room, each once. Below GLOBAL_MIN_PLAYERS
 *   the room adds nothing; once it reaches them, the points from before count too.
 * - qualified: true once players reached GLOBAL_MIN_PLAYERS (absent before). It holds no ID and
 *   stays when a player is forgotten, so one player deleting their data does not stop the others'
 *   points (Ruling P-B29).
 * - credited: { <game>: { <userId>: { points, correct } } }, how far the room's tally was looked at
 *   for the leaderboard. Points past it are new; points up to it went to the leaderboard, or were
 *   left out for good because the player was private or the server had the leaderboard off.
 * - endTally: only in an ending room, scoreCopy of the tally it dropped, for its last write.
 */

/** The leaderboard day of a time, as 'YYYY-MM-DD'; a day starts at midnight in Taipei. */
export function globalDay(now) {
  return new Date(now + GLOBAL_DAY_OFFSET_MS).toISOString().slice(0, 10);
}

export function newGlobalState() {
  return { players: [], credited: {} };
}

/**
 * Note a player who answered correctly; returns true when they were not noted before (the room
 * stores the state then, qualified included).
 */
export function notePlayer(state, userId) {
  if (state.players.includes(userId)) return false;
  state.players.push(userId);
  if (state.players.length >= GLOBAL_MIN_PLAYERS) state.qualified = true;
  return true;
}

/**
 * Whether enough players answered correctly for the room's points to count. A room stored before
 * the flag existed is judged by its players.
 */
export function qualifies(state) {
  return state.qualified === true || state.players.length >= GLOBAL_MIN_PLAYERS;
}

/** A copy of a tally with only what globalRows reads: { <game>: { <userId>: { points, correct } } }. */
export function scoreCopy(tally) {
  return Object.fromEntries(Object.entries(tally).map(([game, players]) => [
    game,
    Object.fromEntries(Object.entries(players).map(([userId, { points, correct }]) => [userId, { points, correct }])),
  ]));
}

/**
 * The players whose points in tally are past credited: the ones a batch has to look up. None below
 * GLOBAL_MIN_PLAYERS, where nothing is credited yet.
 */
export function uncreditedPlayers(state, tally) {
  const userIds = new Set();
  if (!qualifies(state)) return userIds;
  for (const [game, players] of Object.entries(tally)) {
    for (const [userId, { points }] of Object.entries(players)) {
      if (points > (state.credited[game]?.[userId]?.points ?? 0)) userIds.add(userId);
    }
  }
  return userIds;
}

/**
 * The leaderboard rows the tally adds since the last call, and the credited to store with them.
 * Each row is { userId, game, points, correct }: the player's growth past credited, given only
 * when it has points, the server has the leaderboard on (eligible) and the player is in publicIds.
 * The growth of every other player in readIds (whose public status was read) is passed over all
 * the same, so it never counts later; a player not in readIds keeps their credited for a later call.
 * Below GLOBAL_MIN_PLAYERS nothing is passed over and credited comes back as it was. The state is
 * not changed.
 */
export function globalRows({ state, tally, eligible, readIds, publicIds }) {
  if (!qualifies(state)) return { rows: [], credited: state.credited };
  const rows = [];
  const credited = {};
  for (const [game, players] of Object.entries(tally)) {
    for (const [userId, { points, correct }] of Object.entries(players)) {
      const stored = state.credited[game]?.[userId];
      if (!readIds.has(userId)) {
        if (stored !== undefined) (credited[game] ??= {})[userId] = stored;
        continue;
      }
      const before = stored ?? { points: 0, correct: 0 };
      const gained = points - before.points;
      if (gained > 0 && eligible && publicIds.has(userId)) {
        rows.push({ userId, game, points: gained, correct: correct - before.correct });
      }
      (credited[game] ??= {})[userId] = { points, correct };
    }
  }
  return { rows, credited };
}
