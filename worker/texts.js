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

// Discord rejects a message over 2000 characters. With names cut to 32, a leaderboard of 10
// players (and 10 repeaters) or one game's part of the summary stays far below it.
const MESSAGE_MAX_CHARS = 2000;
const NAME_MAX_CHARS = 32;
const SUMMARY_HEADER = 'Room ended. Results:';

const gameLabel = (game) => GAME_LABELS[game] ?? game;

/** Backticks in a name would break out of the code block; long names are cut to 32 characters. */
export function safeName(name) {
  const chars = [...name.replaceAll('`', "'")];
  return chars.length > NAME_MAX_CHARS ? `${chars.slice(0, NAME_MAX_CHARS - 1).join('')}…` : chars.join('');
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

/**
 * bot.py's leaderboard_text from ready-made rows: top ranks the players, repeats lists those who
 * most often guessed something already unlocked. progress is [found, total] for the open game, or null.
 */
export function leaderboardFromRows(game, top, repeats, progress = null) {
  let text = rankingText(boardHeader(game, progress), top);
  if (repeats.length > 0) {
    const lines = repeats.map(
      (row, i) => `${String(i + 1).padStart(2)}. ${safeName(row.name)}  ${row.repeats} ${row.repeats === 1 ? 'time' : 'times'}`,
    );
    text += `\n${REACTIONS.already} Already unlocked by someone else\n\`\`\`\n${lines.join('\n')}\n\`\`\``;
  }
  return text;
}

/** bot.py's leaderboard_text for a room's in-memory tally. */
export function leaderboardText(game, tally, progress, n = 10) {
  return leaderboardFromRows(game, topPlayers(tally, game, n), topRepeats(tally, game, n), progress);
}

/** bot.py's leaderboard_all_text: totals over every game. */
export function allGamesLeaderboardText(rows) {
  return rankingText('All games leaderboard', rows);
}

/**
 * The messages posted when a room ends. summary is { games: [{ key, title, found, total, top }] }
 * where top holds the ranking rows ({ name, points, correct, attempts }) of that game. The
 * header uses title, or the game's label when there is none. One message when it fits in
 * Discord's limit, otherwise one per game.
 */
export function roomSummaryMessages({ games }) {
  const sections = games.map(({ key, title, found, total, top }) => {
    const header = `${title || gameLabel(key)} leaderboard (unlocked ${found}/${total})`;
    return rankingText(header, top);
  });
  const whole = [SUMMARY_HEADER, ...sections].join('\n');
  if (whole.length <= MESSAGE_MAX_CHARS) return [whole];
  return [`${SUMMARY_HEADER}\n${sections[0]}`, ...sections.slice(1)];
}

const GLOBAL_EMPTY = 'No one is on the board yet.';

/**
 * The messages of /rank global. boards is [{ header, rows }] with rows { name, points, correct }.
 * One message when everything fits in Discord's limit, otherwise one per board.
 */
export function globalLeaderboardMessages(boards) {
  const sections = boards.map(({ header, rows }) => {
    if (rows.length === 0) return `${header}\n${GLOBAL_EMPTY}`;
    const lines = rows.map((row, i) => `${String(i + 1).padStart(2)}. ${safeName(row.name)}  ${row.points} pts  (${row.correct} correct)`);
    return `${header}\n\`\`\`\n${lines.join('\n')}\n\`\`\``;
  });
  const whole = sections.join('\n');
  return whole.length <= MESSAGE_MAX_CHARS ? [whole] : sections;
}