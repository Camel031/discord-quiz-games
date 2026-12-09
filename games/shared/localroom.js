/**
 * The single-machine game room: answer matching through each game's rules
 * module, the state of every game, and the snapshot and events the game pages
 * render. DOM-free and timer-free (time comes only from `now`), so Node tests,
 * the shell page and a server can share the same shapes.
 */

export const LOCAL_PLAYER = '本機';
export const FEED_SIZE = 6;

function blankState() {
  return {
    found: new Map(), // id -> { by, at }, in unlock order
    foundCounted: 0,
    scores: new Map(), // player -> points this round, in first-score order
    feed: [], // newest first
    latest: null,
    over: false,
    revealed: false,
    missed: [],
    hintLevel: new Map(), // id -> number of hints opened
    timer: { started: false, bankedMs: 0, runStart: null, stoppedMs: null },
  };
}

/**
 * A room whose `current` game starts as the given key; `now` returns milliseconds.
 * `hostName` credits host guesses; `revealItem(key, item)` wraps every item the room sends.
 */
export function createLocalRoom({
  current, now = () => Date.now(), hostName = LOCAL_PLAYER, revealItem = (key, item) => item,
}) {
  const games = new Map(); // key -> { key, rules, index, ids, idSet, total, state }
  const listeners = new Set();
  let seq = 0;

  function emit(key, kind, payload = {}) {
    seq += 1;
    const event = { type: 'event', seq, game: key, kind, ...payload };
    for (const listener of [...listeners]) {
      try {
        // Each listener gets its own copy, so none can change the room or what the next one sees.
        listener(structuredClone(event));
      } catch (err) {
        console.error('[localroom] a room listener failed', err);
      }
    }
  }

  const revealOf = (game, id) => revealItem(game.key, game.rules.reveal(game.index, id));

  const emitTimer = (game) => emit(game.key, 'timer', { timer: { ...game.state.timer } });

  // The clock counts only while the game is started, not handed in, and the current one.
  function runTimer(game) {
    const { timer, over } = game.state;
    if (!timer.started || over || game.key !== current || timer.runStart !== null) return false;
    timer.runStart = now();
    return true;
  }

  function pauseTimer(game) {
    const { timer } = game.state;
    if (timer.runStart === null) return false;
    timer.bankedMs += now() - timer.runStart;
    timer.runStart = null;
    return true;
  }

  function startTimer(game) {
    const { timer, over } = game.state;
    if (over) return;
    const first = !timer.started;
    timer.started = true;
    const ran = runTimer(game);
    if (first || ran) emitTimer(game);
  }

  function finish(game) {
    const { state } = game;
    if (state.over) return;
    state.over = true;
    pauseTimer(game);
    state.timer.stoppedMs = state.timer.bankedMs;
    emit(game.key, 'over', { timer: { ...state.timer } });
  }

  function reveal(game) {
    finish(game);
    const { state } = game;
    if (state.revealed) return;
    state.revealed = true;
    state.missed = game.ids.filter((id) => !state.found.has(id)).map((id) => revealOf(game, id));
    emit(game.key, 'reveal', { missed: state.missed });
  }

  function restart(game) {
    game.state = blankState();
    emit(game.key, 'reset');
  }

  function openHint(game, id) {
    const { rules, index, state } = game;
    if (typeof rules.hints !== 'function' || !game.idSet.has(id)) return;
    // A Bonus item has no pin before it is found, so the page never asks for its hints.
    if (!rules.counted(index, id)) return;
    if (state.found.has(id) || state.revealed || state.over) return;
    const all = rules.hints(index, id);
    const level = Math.min(all.length, (state.hintLevel.get(id) || 0) + 1);
    state.hintLevel.set(id, level);
    emit(game.key, 'hint', { id, hints: all.slice(0, level) });
  }

  function switchTo(key) {
    if (key === current) return;
    const previous = games.get(current);
    current = key;
    emit(key, 'switch', { current: key });
    if (previous && pauseTimer(previous)) emitTimer(previous);
    const next = games.get(key);
    if (next && runTimer(next)) emitTimer(next);
  }

  function addFeed(state, entry) {
    state.feed.unshift(entry);
    state.feed.length = Math.min(state.feed.length, FEED_SIZE);
    return entry;
  }

  function guess(key, text, author) {
    const game = games.get(key);
    // The shell checks readiness itself; this only keeps an early guess from throwing.
    if (!game) return { game: key, status: 'wrong', gained: 0, message: '', found: 0, total: 0 };
    const { rules, index, state } = game;
    const raw = String(text ?? '').trim();
    const who = author || hostName;
    const result = (status, gained, message) => ({
      game: key, status, gained, message, found: state.foundCounted, total: game.total,
    });
    if (!raw) return result('wrong', 0, '');
    if (state.over) return result('wrong', 0, '已經交卷了');
    startTimer(game);

    const match = rules.match(index, raw);
    if (match?.id === undefined) {
      const hint = match?.hint ?? null;
      const message = hint ?? rules.describe(index, { status: 'wrong', text: raw });
      const entry = addFeed(state, { status: 'wrong', who, text: raw, gained: 0, item: null, hint });
      emit(key, 'wrong', { entry, message });
      return result('wrong', 0, message);
    }

    const { id } = match;
    if (state.found.has(id)) {
      const message = rules.describe(index, { status: 'already', id, text: raw });
      const entry = addFeed(state, { status: 'already', who, text: raw, gained: 0, item: revealOf(game, id), hint: null });
      emit(key, 'already', { entry, message });
      return result('already', 0, message);
    }

    const gained = rules.points(index, id);
    const counted = rules.counted(index, id);
    const at = now();
    state.found.set(id, { by: who, at });
    if (counted) state.foundCounted += 1;
    state.latest = id;
    state.scores.set(who, (state.scores.get(who) || 0) + gained);
    const message = rules.describe(index, { status: 'correct', id, gained, text: raw });
    const entry = addFeed(state, { status: 'correct', who, text: raw, gained, item: revealOf(game, id), hint: null });
    const out = result('correct', gained, message);
    emit(key, 'found', { entry, message, found: state.foundCounted, total: game.total, scores: [...state.scores], at });
    if (counted && state.foundCounted === game.total) finish(game);
    return out;
  }

  // Actions that change one added game; switch and guess are handled before these.
  const gameActions = {
    start: startTimer,
    finish,
    reveal,
    restart,
    hint: (game, cmd) => openHint(game, cmd.item),
  };

  function snapshot(key) {
    const game = games.get(key);
    if (!game) return null;
    const { rules, index, state } = game;
    return {
      key,
      seq,
      total: game.total,
      found: [...state.found].map(([id, { by, at }]) => ({ item: revealOf(game, id), by, at })),
      latest: state.latest,
      scores: [...state.scores],
      feed: structuredClone(state.feed),
      timer: { ...state.timer },
      now: now(),
      over: state.over,
      revealed: state.revealed,
      missed: structuredClone(state.missed),
      hints: Object.fromEntries([...state.hintLevel].map(([id, level]) => [id, rules.hints(index, id).slice(0, level)])),
      info: typeof rules.info === 'function' ? structuredClone(rules.info(index)) : {},
    };
  }

  const room = {
    get current() {
      return current;
    },

    get seq() {
      return seq;
    },

    /** Build the game's index and give it a blank state. */
    add({ key, rules, answers }) {
      const index = rules.build(answers);
      const ids = rules.ids(index);
      const total = ids.filter((id) => rules.counted(index, id)).length;
      games.set(key, { key, rules, index, ids, idSet: new Set(ids), total, state: blankState() });
    },

    has(key) {
      return games.has(key);
    },

    /** A guess for the current game; an empty author is the host. Returns the bridge `result` fields. */
    guess(text, author) {
      return guess(current, text, author);
    },

    /** Whether text is an answer of the current game, found or not, without guessing it. */
    check(text) {
      const game = games.get(current);
      if (!game) return false;
      return game.rules.match(game.index, String(text ?? '').trim())?.id !== undefined;
    },

    /** A host command; only `guess` returns a result. */
    command(cmd) {
      const { action, game: key = current } = cmd;
      if (action === 'guess') return guess(key, cmd.text, hostName);
      if (action === 'switch') {
        switchTo(key);
        return undefined;
      }
      if (!Object.hasOwn(gameActions, action)) throw new Error(`unknown room action: ${action}`);
      const game = games.get(key);
      if (game) gameActions[action](game, cmd);
      return undefined;
    },

    snapshot,

    /** Everything needed to rebuild this room with `restore`; safe to JSON.stringify. */
    exportState() {
      const out = {};
      for (const [key, { state }] of games) {
        out[key] = structuredClone({
          found: [...state.found],
          foundCounted: state.foundCounted,
          scores: [...state.scores],
          feed: state.feed,
          latest: state.latest,
          over: state.over,
          revealed: state.revealed,
          missed: state.missed,
          hintLevel: [...state.hintLevel],
          timer: state.timer,
        });
      }
      return { version: 1, current, seq, games: out };
    },

    /** Load an exported state into the games already added; emits no events. */
    restore(saved) {
      if (saved?.version !== 1) throw new Error('unsupported room state version');
      if (!games.has(saved.current)) throw new Error('room state has a current game that is not added');
      if (!Number.isInteger(saved.seq) || saved.seq < 0) throw new Error('room state has an invalid seq');
      // Build every state first, so bad data for any game leaves the room as it was.
      const next = new Map();
      for (const key of games.keys()) {
        const data = saved.games?.[key];
        if (!data) continue;
        const copy = structuredClone(data);
        if (![copy.found, copy.scores, copy.hintLevel, copy.feed, copy.missed].every(Array.isArray) || typeof copy.timer !== 'object' || copy.timer === null) {
          throw new Error(`room state for ${key} is malformed`);
        }
        next.set(key, {
          ...copy,
          found: new Map(copy.found),
          scores: new Map(copy.scores),
          hintLevel: new Map(copy.hintLevel),
        });
      }
      for (const [key, state] of next) games.get(key).state = state;
      current = saved.current;
      seq = saved.seq;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return Object.freeze(room);
}
