import { norm } from '../shared/norm.js';

const LABEL_MAX = 12;
const LABEL_LATIN_MAX = 16;
const TRAILING_SYMBOLS = /[\s&+\-,.:;/|·、，]+$/u;

/** A map label short enough to read; preferHan lets a long mixed name keep only its Chinese part. */
function labelText(name, preferHan = true) {
  if (name.length <= LABEL_MAX) return name;
  const words = name.split(/\s+/);
  if (words.length > 1) {
    // "必應創造展演空間 B'IN LIVE SPACE": the Chinese part alone is the label, if it says enough.
    const han = words.filter((part) => /\p{Script=Han}/u.test(part)).join('');
    if (preferHan && han.length >= 2 && han.length <= LABEL_MAX) return han;
    let out = '';
    for (const word of words) {
      const next = out ? `${out} ${word}` : word;
      if (next.length > LABEL_LATIN_MAX) break;
      out = next;
    }
    if (out === name) return name;
    out = out.replace(TRAILING_SYMBOLS, '');
    if (out) return `${out}…`;
  }
  return `${name.slice(0, LABEL_MAX).replace(TRAILING_SYMBOLS, '')}…`;
}

/**
 * Two names can shorten to the same label (two 後台 venues): those keep a longer
 * form, then the full name.
 */
function buildLabels(venues) {
  const labels = new Map();
  const forms = [(v) => labelText(v.name), (v) => labelText(v.name, false), (v) => v.name];
  let pending = venues;
  for (const form of forms) {
    const count = new Map();
    for (const v of pending) count.set(form(v), (count.get(form(v)) || 0) + 1);
    for (const v of pending) labels.set(v.id, form(v));
    pending = pending.filter((v) => count.get(form(v)) > 1);
    if (!pending.length) break;
  }
  return labels;
}

/**
 * Answer rules for the live houses game. DOM-free, so Node tests, the browser
 * and the server can share it.
 */
const rules = {
  key: 'livehouses',

  /**
   * Build the lookup index from the parsed answers.json. A normalized answer
   * shared by two venues is not an answer and is left out. Brand keys only
   * feed the hint and are never answers.
   */
  build(answers) {
    const records = new Map();
    const owners = new Map();
    for (const venue of answers.venues) {
      records.set(venue.id, venue);
      for (const answer of venue.answers) {
        const key = norm(answer);
        const ids = owners.get(key) || new Set();
        ids.add(venue.id);
        owners.set(key, ids);
      }
    }
    const answerMap = new Map();
    for (const [key, ids] of owners) {
      if (ids.size === 1) answerMap.set(key, [...ids][0]);
    }
    const brands = new Map();
    for (const [brand, example] of Object.entries(answers.brands || {})) brands.set(norm(brand), example);
    return { records, answerMap, brands, labels: buildLabels(answers.venues) };
  },

  ids(index) {
    return [...index.records.keys()];
  },

  match(index, text) {
    const key = norm(text);
    const id = index.answerMap.get(key);
    if (id !== undefined) return { id };
    if (index.brands.has(key)) return { hint: `請打分店名，例如 ${index.brands.get(key)}` };
    return null;
  },

  points() {
    return 1;
  },

  counted() {
    return true;
  },

  hints(index, id) {
    return [...index.records.get(id).hints];
  },

  reveal(index, id) {
    const { answers, hints, ...rest } = index.records.get(id);
    return { ...structuredClone(rest), label: index.labels.get(id) };
  },

  info(index) {
    const first = [...index.brands.values()][0];
    return { brandExample: first ? `，例如 ${first}` : '' };
  },

  describe(index, outcome) {
    if (outcome.status === 'correct') return `答對：${index.records.get(outcome.id).name}，得 1 分`;
    if (outcome.status === 'already') return `已經收過這張票根：${index.records.get(outcome.id).name}`;
    return `「${outcome.text}」不在名單上`;
  },
};

export default rules;
