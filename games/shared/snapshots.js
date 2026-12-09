/**
 * Applies room events to a game snapshot, so a browser that holds a snapshot
 * and receives the room's events ends up with what `room.snapshot` would report.
 */

import { FEED_SIZE } from './localroom.js';

const BLANK_TIMER = { started: false, bankedMs: 0, runStart: null, stoppedMs: null };

const withFeed = (snapshot, entry) => [entry, ...snapshot.feed].slice(0, FEED_SIZE);

const reducers = {
  found: (snapshot, event) => ({
    found: [...snapshot.found, { item: event.entry.item, by: event.entry.who, at: event.at }],
    latest: event.entry.item.id,
    feed: withFeed(snapshot, event.entry),
    scores: event.scores,
  }),
  already: (snapshot, event) => ({ feed: withFeed(snapshot, event.entry) }),
  wrong: (snapshot, event) => ({ feed: withFeed(snapshot, event.entry) }),
  timer: (snapshot, event) => ({ timer: event.timer }),
  over: (snapshot, event) => ({ over: true, timer: event.timer }),
  reveal: (snapshot, event) => ({ revealed: true, missed: event.missed }),
  hint: (snapshot, event) => ({ hints: { ...snapshot.hints, [event.id]: event.hints } }),
  reset: () => ({
    found: [],
    latest: null,
    scores: [],
    feed: [],
    timer: { ...BLANK_TIMER },
    over: false,
    revealed: false,
    missed: [],
    hints: {},
  }),
};

/** A new snapshot with the event applied; the input is never changed. */
export function applyEvent(snapshot, event) {
  if (event.game !== snapshot.key || event.kind === 'switch') return snapshot;
  const reduce = reducers[event.kind];
  return { ...snapshot, ...(reduce ? reduce(snapshot, event) : {}), seq: event.seq };
}
