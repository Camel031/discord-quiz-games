import { parseGuessWords, joinScripts } from '../games/shared/guesswords.js';

const STATUS_ORDER = ['correct', 'already', 'wrong'];

/**
 * Turn one Discord message into guesses, the way bot.py's on_message does. Each
 * comma-separated part goes through joinScripts, an answer repeated within the message is
 * sent once, and every answer is guessed in the room under the author's name.
 *
 * Returns { guesses: [{ text, result }], statuses, completed }. statuses lists each result
 * status at most once, in the order correct, already, wrong. completed is true when this
 * message unlocked the last counted item of the current game.
 */
export async function handleChat(room, { authorId, name, content }) {
  const guesses = [];
  const seen = new Set();
  const found = new Set();
  let completed = false;

  for (const words of parseGuessWords(content)) {
    const texts = await joinScripts(words, (text) => room.check(text));
    for (const text of texts) {
      if (seen.has(text)) continue;
      seen.add(text);
      const result = room.guess(text, name);
      guesses.push({ text, result });
      found.add(result.status);
      if (result.status === 'correct' && result.total > 0 && result.found === result.total) completed = true;
    }
  }
  return { guesses, statuses: STATUS_ORDER.filter((status) => found.has(status)), completed };
}
