import { norm } from '../shared/norm.js';

/**
 * Answer rules for the fake test game: two items, answers 甲 and 乙. DOM-free, so the
 * shell can load it like any other game's rules.js.
 */
const rules = {
  key: 'fake',

  /** Build the lookup index from the parsed answers.json. */
  build(answers) {
    const records = new Map();
    const aliasMap = new Map();
    for (const item of answers) {
      records.set(item.id, item);
      for (const alias of item.aliases) aliasMap.set(norm(alias), item.id);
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
    if (outcome.status === 'correct') return `${index.records.get(outcome.id).name} 已解鎖`;
    if (outcome.status === 'already') return `${index.records.get(outcome.id).name} 已經解鎖過了`;
    return `「${outcome.text}」不是答案`;
  },
};

export default rules;
