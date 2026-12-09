/**
 * Per-Discord-user stats, shaped like scores.py's Scoreboard and plain JSON:
 * { <game>: { <userId>: { name, points, correct, attempts, repeats } } }
 */

/** Record one guess result ({ gained, status }) like Scoreboard.record; returns the user's stats. */
export function recordGuess(tally, game, userId, name, result) {
  const players = (tally[game] ??= {});
  const stats = (players[userId] ??= { name, points: 0, correct: 0, attempts: 0, repeats: 0 });
  stats.name = name;
  stats.attempts += 1;
  if (result.gained > 0) {
    stats.correct += 1;
    stats.points += result.gained;
  } else if (result.status === 'already') {
    stats.repeats += 1;
  }
  return stats;
}

const withId = ([userId, stats]) => ({ userId, ...stats });

/** Best players first: most points, then most correct guesses, then fewest tries. Players without points are left out. */
export function topPlayers(tally, game, n) {
  return Object.entries(tally[game] ?? {})
    .sort(([, a], [, b]) => b.points - a.points || b.correct - a.correct || a.attempts - b.attempts)
    .filter(([, stats]) => stats.points > 0)
    .slice(0, n)
    .map(withId);
}

/** Players who most often guessed something already unlocked. */
export function topRepeats(tally, game, n) {
  return Object.entries(tally[game] ?? {})
    .sort(([, a], [, b]) => b.repeats - a.repeats)
    .filter(([, stats]) => stats.repeats > 0)
    .slice(0, n)
    .map(withId);
}
