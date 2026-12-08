import { norm } from '../shared/norm.js';

const REGULAR_POINTS = 1;
const BONUS_POINTS = 2;

/**
 * Answer rules for the festivals game. DOM-free, so Node tests, the browser
 * and the server can share it.
 */
const rules = {
  key: 'festivals',

  /**
   * Build the lookup index from the parsed answers.json. A normalized answer
   * shared by two festivals is not an answer and is left out.
   */
  build(answers) {
    const records = new Map();
    const owners = new Map();
    for (const item of answers) {
      records.set(item.id, item);
      for (const answer of item.answers) {
        const key = norm(answer);
        const ids = owners.get(key) || new Set();
        ids.add(item.id);
        owners.set(key, ids);
      }
    }
    const answerMap = new Map();
    for (const [key, ids] of owners) {
      if (ids.size === 1) answerMap.set(key, [...ids][0]);
    }
    return { records, answerMap };
  },

  ids(index) {
    return [...index.records.keys()];
  },

  match(index, text) {
    const id = index.answerMap.get(norm(text));
    return id === undefined ? null : { id };
  },

  points(index, id) {
    return index.records.get(id).bonus ? BONUS_POINTS : REGULAR_POINTS;
  },

  counted(index, id) {
    return !index.records.get(id).bonus;
  },

  hints(index, id) {
    return [...index.records.get(id).hints];
  },

  reveal(index, id) {
    const { answers, hints, ...rest } = index.records.get(id);
    return structuredClone(rest);
  },

  describe(index, outcome) {
    const name = outcome.id === undefined ? '' : index.records.get(outcome.id).name;
    if (outcome.status === 'correct') {
      const prefix = index.records.get(outcome.id).bonus ? '答對 Bonus 題' : '答對';
      return `${prefix}：${name}，得 ${outcome.gained} 分`;
    }
    if (outcome.status === 'already') return `已經收過這條手環：${name}`;
    return `「${outcome.text}」不在名單上`;
  },
};

export default rules;
