import { norm } from '../shared/norm.js';

/**
 * Answer rules for the universities game. DOM-free, so Node tests, the browser
 * and the server can share it.
 */
const rules = {
  key: 'universities',

  /**
   * Build the lookup index from the parsed answers.json. A normalized alias
   * shared by two items is not an answer and is left out.
   */
  build(answers) {
    const records = new Map();
    const owners = new Map();
    for (const item of answers) {
      records.set(item.id, item);
      for (const alias of item.aliases) {
        const key = norm(alias);
        const ids = owners.get(key) || new Set();
        ids.add(item.id);
        owners.set(key, ids);
      }
    }
    const aliasMap = new Map();
    for (const [key, ids] of owners) {
      if (ids.size === 1) aliasMap.set(key, [...ids][0]);
    }
    return { records, aliasMap };
  },

  ids(index) {
    return [...index.records.keys()];
  },

  match(index, text) {
    const id = index.aliasMap.get(norm(text));
    return id === undefined ? null : { id };
  },

  points() {
    return 1;
  },

  counted() {
    return true;
  },

  reveal(index, id) {
    const { aliases, ...rest } = index.records.get(id);
    return structuredClone(rest);
  },

  describe(index, outcome) {
    if (outcome.status === 'correct') return `✓ ${index.records.get(outcome.id).name}`;
    if (outcome.status === 'already') return `已經劃記過：${index.records.get(outcome.id).name}`;
    return `「${outcome.text}」不在名單上`;
  },
};

export default rules;
