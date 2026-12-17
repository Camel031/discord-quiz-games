/**
 * The room record in Durable Object storage, one key per part:
 * meta, room (LocalRoom exportState), tally, recent (message IDs), announced (games whose
 * final standings were posted), reactions (the reaction queue), scores (the score buffer, kept
 * until an ending room has written it), global (what the room gave the cross-server leaderboard,
 * worker/globalcredit.js) and, once ended, summary.
 * kv is the synchronous ctx.storage.kv interface: { get(key), put(key, value), delete(key) }.
 */
const KEYS = ['meta', 'room', 'tally', 'recent', 'announced', 'reactions', 'scores', 'global', 'summary'];

/** The stored record with its keys in order, or null when no room was ever stored. */
export function loadRoom(kv) {
  if (kv.get('meta') === undefined) return null;
  const record = {};
  for (const key of KEYS) {
    const value = kv.get(key);
    if (value !== undefined) record[key] = value;
  }
  return record;
}

/** Write the parts given in record; parts left out keep their stored value, undefined deletes. */
export function saveRoom(kv, record) {
  for (const [key, value] of Object.entries(record)) {
    if (!KEYS.includes(key)) throw new Error(`unknown room record key: ${key}`);
    if (value === undefined) kv.delete(key);
    else kv.put(key, value);
  }
}
