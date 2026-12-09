import { REACTIONS } from './reactions.js';
import { topPlayers, topRepeats } from './tally.js';

/** Discord message texts, ported from bot.py. */

/** Display names of the finished games, as in bot.py's GAME_NAMES. */
export const GAME_LABELS = {
  universities: 'Taiwan universities',
  festivals: 'Taiwan music festivals',
  livehouses: 'Taiwan live houses',
};

export const FINAL_STANDINGS = 'Everything unlocked! Final standings:\n';

const gameLabel = (game) => GAME_LABELS[game] ?? game;

/** Backticks in a name would break out of the code block. */
export function safeName(name) {
  return name.replaceAll('`', "'");
}

/** A header followed by a code block with one line per player. */
export function rankingText(header, rows) {
  if (rows.length === 0) return `${header}\nNo correct answers yet.`;
  const lines = rows.map(
    (row, i) => `${String(i + 1).padStart(2)}. ${safeName(row.name)}  ${row.points} pts  (${row.correct} correct / ${row.attempts} tries)`,
  );
  return `${header}\n\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

function boardHeader(game, progress) {
  const header = `${gameLabel(game)} leaderboard`;
  return progress ? `${header} (unlocked ${progress[0]}/${progress[1]})` : header;
}

/** bot.py's leaderboard_text; progress is [found, total] for the open game, or null. */
export function leaderboardText(game, tally, progress, n = 10) {
  let text = rankingText(boardHeader(game, progress), topPlayers(tally, game, n));
  const repeats = topRepeats(tally, game, n);
  if (repeats.length > 0) {
    const lines = repeats.map(
      (row, i) => `${String(i + 1).padStart(2)}. ${safeName(row.name)}  ${row.repeats} ${row.repeats === 1 ? 'time' : 'times'}`,
    );
    text += `\n${REACTIONS.already} Already unlocked by someone else\n\`\`\`\n${lines.join('\n')}\n\`\`\``;
  }
  return text;
}

/**
 * The text posted when a room ends. summary is { games: [{ key, title, found, total, top }] }
 * where top holds the ranking rows ({ name, points, correct, attempts }) of that game. The
 * header uses title, or the game's label when there is none.
 */
export function roomSummaryText({ games }) {
  const sections = games.map(({ key, title, found, total, top }) => {
    const header = `${title || gameLabel(key)} leaderboard (unlocked ${found}/${total})`;
    return rankingText(header, top);
  });
  return ['Room ended. Results:', ...sections].join('\n');
}
