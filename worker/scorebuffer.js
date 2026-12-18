import { SCORE_FLUSH_MS, SCORE_RETRY_MS } from './limits.js';
import { dropFromTally, isEmptyTally, recordGuess } from './tally.js';

/**
 * The scores a room has not written to D1 yet, stored with the room as plain JSON:
 * { nextSeq, pending, inflight, dueAt, retryAt }
 * - pending: a tally of the guesses since the last batch was taken.
 * - inflight: { seq, games, ...extra } being written; it stays, with the same seq and the extra
 *   fields takeBatch gave it (the leaderboard part), until D1 has it, so a retry after a failure or
 *   a restart is recognised by D1 (score_flushes) and counted once.
 * - dueAt: when pending should be written; retryAt: when a failed write is tried again.
 * Every function but nextFlushAt changes the buffer it is given.
 */
export function newScoreBuffer() {
  return { nextSeq: 1, pending: {}, inflight: null, dueAt: null, retryAt: null };
}

/** Record one guess result like recordGuess; the first one since the last batch sets the due time. */
export function recordPending(buffer, game, userId, name, result, now) {
  recordGuess(buffer.pending, game, userId, name, result);
  buffer.dueAt ??= now + SCORE_FLUSH_MS;
}

// A batch with no player in its games and no leaderboard row has nothing to write.
function isEmptyBatch(games, globalRows = []) {
  return isEmptyTally(games) && globalRows.length === 0;
}

/**
 * The batch to write: the inflight one as it was taken, else pending made inflight under a new seq
 * with the fields of extra; null when nothing waits. Leaderboard rows (extra.globalRows) make a
 * batch even when nothing is pending; its games are empty then.
 */
export function takeBatch(buffer, extra = {}) {
  if (buffer.inflight !== null) return buffer.inflight;
  const games = buffer.pending;
  buffer.pending = {};
  buffer.dueAt = null;
  // No player (games emptied by dropScores, or none at all) and no leaderboard row: nothing is
  // due, and a write that failed before it took a batch has nothing left to retry.
  if (isEmptyBatch(games, extra.globalRows)) {
    buffer.retryAt = null;
    return null;
  }
  buffer.inflight = { ...extra, seq: buffer.nextSeq, games };
  buffer.nextSeq += 1;
  return buffer.inflight;
}

/** D1 has the inflight batch (applied now or before). */
export function batchApplied(buffer) {
  buffer.inflight = null;
  buffer.retryAt = null;
}

/**
 * Writing failed: the inflight batch, which is kept, or a read that taking the next batch needed.
 * Either is tried again later.
 */
export function batchFailed(buffer, now) {
  buffer.retryAt = now + SCORE_RETRY_MS;
}

/**
 * Forget a game, a player or both (dropFromTally's options) in pending and in the inflight batch.
 * The inflight batch's leaderboard rows go only with a player (forgetUser, /profile delete), never
 * with a game: /reset and a server removal leave the leaderboard alone (Ruling P-B20). An inflight
 * batch left with only leaderboard rows is still written; one left with no player and no row is
 * dropped, and its seq is never used again.
 */
export function dropScores(buffer, { game = null, userId = null } = {}) {
  dropFromTally(buffer.pending, { game, userId });
  if (isEmptyTally(buffer.pending)) {
    buffer.pending = {};
    buffer.dueAt = null;
  }
  if (buffer.inflight === null) return;
  dropFromTally(buffer.inflight.games, { game, userId });
  const { globalRows } = buffer.inflight;
  if (globalRows !== undefined && userId !== null) {
    buffer.inflight.globalRows = globalRows.filter((row) => row.userId !== userId);
  }
  if (isEmptyBatch(buffer.inflight.games, buffer.inflight.globalRows)) {
    buffer.inflight = null;
    buffer.retryAt = null; // nothing is left to retry
  }
}

/**
 * When the next write should run, or null when none is due. A failed batch must go before the
 * pending scores, so while it waits its retry time is the next write: an earlier due time would
 * only try D1 again ahead of the retry time, and again at every alarm after that.
 * An inflight batch without retryAt is being written, or its write was cut off by a restart;
 * the latter goes out with the next write, whatever starts it.
 */
export function nextFlushAt(buffer) {
  return buffer.retryAt ?? buffer.dueAt;
}
