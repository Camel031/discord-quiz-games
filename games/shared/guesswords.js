/**
 * Split a chat message into guesses. Must match scores.parse_guess_words and
 * scores.join_scripts in Python; tests/fixtures/guess_words.json holds the cases
 * both sides are checked against.
 */

export const MAX_TOKENS_PER_MESSAGE = 10;
export const MAX_CJK_LENGTH = 20;
export const MAX_LATIN_LENGTH = 64;
export const MAX_MIXED_LENGTH = 30;

const SEPARATORS = /[,，、;；/]+/;
const CJK = "一-鿿";
// ASCII letters plus accented Latin letters (U+00C0-U+024F without the signs × and ÷).
const LATIN_LETTER = "A-Za-zÀ-ÖØ-öø-ɏ";
// Chinese names, possibly with digits, a long school name, or a dash, times sign or middle dot.
const CJK_WORD = new RegExp(`^(?=.*[${CJK}])[${CJK}0-9·×-]{1,${MAX_CJK_LENGTH}}$`, "u");
// One word of a romanized name; it starts with a letter or digit, so "!rank" is no word.
const LATIN_WORD = new RegExp(
  `^(?=.*[${LATIN_LETTER}])[${LATIN_LETTER}0-9][${LATIN_LETTER}0-9'.&@+!·×-]*$`,
  "u",
);
// A bare number or a lone mark joins the English words around it ("Super 346", "Pub & Bar").
const NUMBER = /^[0-9]+$/;
const JOINER = /^[&@+×·-]$/u;
// Chinese and Latin letters in one word, such as "Legacy台中".
const MIXED_WORD = new RegExp(
  `^(?=.*[${CJK}])(?=.*[${LATIN_LETTER}])[${CJK}${LATIN_LETTER}0-9'.&·×-]{1,${MAX_MIXED_LENGTH}}$`,
  "u",
);

/** Split one comma-free chunk into [answer, kind] pairs, or null if it is not guesses. */
function splitChunk(chunk) {
  const answers = [];
  const latinRun = [];

  function flush() {
    if (latinRun.length > 0) {
      const phrase = latinRun.join(" ");
      // Numbers and marks only count next to a real word: "346" alone is chat.
      const hasWord = latinRun.some((w) => LATIN_WORD.test(w));
      latinRun.length = 0;
      if (!hasWord || phrase.length < 2 || phrase.length > MAX_LATIN_LENGTH) return false;
      answers.push([phrase, "latin"]);
    }
    return true;
  }

  for (const word of chunk.split(/\s+/).filter((w) => w !== "")) {
    if (LATIN_WORD.test(word) || NUMBER.test(word) || (latinRun.length > 0 && JOINER.test(word))) {
      latinRun.push(word);
    } else if (CJK_WORD.test(word) || MIXED_WORD.test(word)) {
      // Chinese and mixed-script words are answers on their own.
      if (!flush()) return null;
      answers.push([word, CJK_WORD.test(word) ? "cjk" : "mixed"]);
    } else {
      return null;
    }
  }
  if (!flush()) return null;
  return answers;
}

/**
 * Split a chat message into comma-separated parts of [answer, kind] pairs, kind being
 * "latin", "cjk" or "mixed". A message that is not guesses gives []. Repeats are kept.
 */
export function parseGuessWords(text) {
  const parts = [];
  for (const chunk of text.normalize("NFKC").trim().split(SEPARATORS)) {
    const words = splitChunk(chunk);
    if (words === null) return [];
    if (words.length > 0) parts.push(words);
  }
  const total = parts.reduce((n, words) => n + words.length, 0);
  return total > MAX_TOKENS_PER_MESSAGE ? [] : parts;
}

/**
 * Turn one part from parseGuessWords into guesses. An English answer and the Chinese
 * word next to it become one guess, joined with a space, when known(joined) says the
 * pair is an answer and the two words are not both answers on their own. English pairs
 * with the Chinese word after it first. Each text is passed to known at most once per
 * call; its errors propagate.
 */
export async function joinScripts(words, known) {
  const answers = new Map();

  async function isAnswer(text) {
    if (!answers.has(text)) answers.set(text, await known(text));
    return answers.get(text);
  }

  async function isOneAnswer(first, second) {
    return (await isAnswer(`${first} ${second}`)) && !((await isAnswer(first)) && (await isAnswer(second)));
  }

  const guesses = [];
  let i = 0;
  while (i < words.length) {
    const [text, kind] = words[i];
    const nextKind = i + 1 < words.length ? words[i + 1][1] : null;
    if ((kind === "latin" && nextKind === "cjk") || (kind === "cjk" && nextKind === "latin")) {
      const following = words[i + 1][0];
      // Chinese, English, Chinese: the English word may belong with the Chinese word after it.
      const taken =
        kind === "cjk" &&
        i + 2 < words.length &&
        words[i + 2][1] === "cjk" &&
        (await isOneAnswer(following, words[i + 2][0]));
      if (!taken && (await isOneAnswer(text, following))) {
        guesses.push(`${text} ${following}`);
        i += 2;
        continue;
      }
    }
    guesses.push(text);
    i += 1;
  }
  return guesses;
}
