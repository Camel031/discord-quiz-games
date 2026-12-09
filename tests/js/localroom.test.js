import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLocalRoom, LOCAL_PLAYER, FEED_SIZE } from '../../games/shared/localroom.js';
import universities from '../../games/universities/rules.js';

// Two items: `a` is worth 1 point and has two hints; `b` is a Bonus worth 2 points that is not counted.
// Like every festivals Bonus item, `b` has a hint, which the room must never open.
const ANSWERS = [
  { id: 'a', name: 'A', answer: '甲', points: 1, bonus: false, hints: ['第一段', '第二段'] },
  { id: 'b', name: 'B', answer: '乙', points: 2, bonus: true, hints: ['乙的提示'] },
];
const A = { id: 'a', name: 'A', points: 1, bonus: false };
const B = { id: 'b', name: 'B', points: 2, bonus: true };
const HINT_TEXT = '丙';
const HINT = '請打全名';

const fakeRules = {
  key: 'fake',
  build(answers) {
    return { items: new Map(answers.map((item) => [item.id, item])) };
  },
  ids(index) {
    return [...index.items.keys()];
  },
  match(index, text) {
    if (text === HINT_TEXT) return { hint: HINT };
    for (const item of index.items.values()) if (item.answer === text) return { id: item.id };
    return null;
  },
  points(index, id) {
    return index.items.get(id).points;
  },
  counted(index, id) {
    return !index.items.get(id).bonus;
  },
  hints(index, id) {
    return [...index.items.get(id).hints];
  },
  reveal(index, id) {
    const { answer, hints, ...rest } = index.items.get(id);
    return structuredClone(rest);
  },
  info() {
    return { note: 'fake' };
  },
  describe(index, { status, id, gained, text }) {
    if (status === 'correct') return `答對：${index.items.get(id).name}，得 ${gained} 分`;
    if (status === 'already') return `已經答過：${index.items.get(id).name}`;
    return `「${text}」不在名單上`;
  },
};
const { hints: _hints, ...plainRules } = fakeRules;

const BLANK_TIMER = { started: false, bankedMs: 0, runStart: null, stoppedMs: null };

function setup() {
  const clock = { t: 1000 };
  const room = createLocalRoom({ current: 'one', now: () => clock.t });
  room.add({ key: 'one', rules: fakeRules, answers: ANSWERS });
  room.add({ key: 'two', rules: fakeRules, answers: ANSWERS });
  const events = [];
  room.subscribe((event) => events.push(event));
  return { room, clock, events };
}

const kinds = (events) => events.map((event) => event.kind);
// The event without its envelope, so a test can compare the payload.
const strip = ({ type, seq, ...rest }) => rest;

test('correct guess unlocks, scores and reports counted totals', () => {
  const { room, clock, events } = setup();
  clock.t = 2000;
  const result = room.guess('甲', '小明');
  assert.deepEqual(result, { game: 'one', status: 'correct', gained: 1, message: '答對：A，得 1 分', found: 1, total: 1 });

  const snap = room.snapshot('one');
  const entry = { status: 'correct', who: '小明', text: '甲', gained: 1, item: A, hint: null };
  assert.deepEqual(snap.found, [{ item: A, by: '小明', at: 2000 }]);
  assert.equal(snap.latest, 'a');
  assert.deepEqual(snap.scores, [['小明', 1]]);
  assert.deepEqual(snap.feed, [entry]);
  assert.deepEqual(strip(events.find((event) => event.kind === 'found')), {
    kind: 'found', game: 'one', entry, message: '答對：A，得 1 分', found: 1, total: 1, scores: [['小明', 1]], at: 2000,
  });
});

test('already and wrong do not score', () => {
  const { room, events } = setup();
  room.guess('乙', '小明');
  events.length = 0;

  const base = { game: 'one', gained: 0, found: 0, total: 1 };
  assert.deepEqual(room.guess('乙', '小華'), { ...base, status: 'already', message: '已經答過：B' });
  assert.deepEqual(room.guess('丁', '小華'), { ...base, status: 'wrong', message: '「丁」不在名單上' });
  assert.deepEqual(room.guess(` ${HINT_TEXT} `, '小華'), { ...base, status: 'wrong', message: HINT });

  assert.deepEqual(events.map(strip), [
    { kind: 'already', game: 'one', entry: { status: 'already', who: '小華', text: '乙', gained: 0, item: B, hint: null }, message: '已經答過：B' },
    { kind: 'wrong', game: 'one', entry: { status: 'wrong', who: '小華', text: '丁', gained: 0, item: null, hint: null }, message: '「丁」不在名單上' },
    { kind: 'wrong', game: 'one', entry: { status: 'wrong', who: '小華', text: HINT_TEXT, gained: 0, item: null, hint: HINT }, message: HINT },
  ]);
  const snap = room.snapshot('one');
  assert.deepEqual(snap.scores, [['小明', 2]]);
  assert.deepEqual(snap.found.map((f) => f.item.id), ['b']);
  assert.deepEqual(snap.feed.map((e) => e.status), ['wrong', 'wrong', 'already', 'correct']);
});

test('empty text and guess after finish return wrong without events', () => {
  const { room, events } = setup();
  assert.deepEqual(room.guess('   ', '小明'), { game: 'one', status: 'wrong', gained: 0, message: '', found: 0, total: 1 });
  assert.deepEqual(events, []);
  assert.deepEqual(room.snapshot('one').timer, BLANK_TIMER);

  room.command({ action: 'finish' });
  events.length = 0;
  const handedIn = { game: 'one', status: 'wrong', gained: 0, message: '已經交卷了', found: 0, total: 1 };
  assert.deepEqual(room.guess('甲', '小明'), handedIn);
  assert.deepEqual(room.command({ action: 'guess', text: '甲' }), handedIn);
  assert.deepEqual(events, []);
  const snap = room.snapshot('one');
  assert.deepEqual(snap.timer, { ...BLANK_TIMER, stoppedMs: 0 });
  assert.deepEqual(snap.feed, []);
});

test('bonus does not change found or total and does not finish', () => {
  const { room, events } = setup();
  const result = room.guess('乙', '小明');
  assert.deepEqual(result, { game: 'one', status: 'correct', gained: 2, message: '答對：B，得 2 分', found: 0, total: 1 });
  assert.deepEqual(kinds(events), ['timer', 'found']);
  assert.equal(events[1].found, 0);
  assert.equal(events[1].total, 1);

  const snap = room.snapshot('one');
  assert.equal(snap.over, false);
  assert.equal(snap.total, 1);
  assert.deepEqual(snap.found.map((f) => f.item), [B]);
  assert.equal(snap.latest, 'b');
  assert.deepEqual(snap.scores, [['小明', 2]]);
});

test('the last counted item finishes the game after the found event', () => {
  const { room, clock, events } = setup();
  room.command({ action: 'start' });
  clock.t = 4000;
  const result = room.guess('甲', '小明');
  assert.deepEqual(result, { game: 'one', status: 'correct', gained: 1, message: '答對：A，得 1 分', found: 1, total: 1 });
  assert.deepEqual(kinds(events), ['timer', 'found', 'over']);
  const stopped = { started: true, bankedMs: 3000, runStart: null, stoppedMs: 3000 };
  assert.deepEqual(events[2].timer, stopped);

  clock.t = 9000;
  const snap = room.snapshot('one');
  assert.equal(snap.over, true);
  assert.equal(snap.revealed, false);
  assert.deepEqual(snap.timer, stopped);
});

test('timer runs only for the current started game', () => {
  const { room, clock, events } = setup();
  // Not started yet: switching does not run either clock.
  room.command({ action: 'switch', game: 'two' });
  room.command({ action: 'switch', game: 'one' });
  assert.deepEqual(events.map(strip), [
    { kind: 'switch', game: 'two', current: 'two' },
    { kind: 'switch', game: 'one', current: 'one' },
  ]);

  events.length = 0;
  clock.t = 2000;
  room.command({ action: 'start' });
  room.command({ action: 'start' }); // already running
  room.command({ action: 'start', game: 'two' }); // started, but not on screen
  assert.deepEqual(events.map(strip), [
    { kind: 'timer', game: 'one', timer: { started: true, bankedMs: 0, runStart: 2000, stoppedMs: null } },
    { kind: 'timer', game: 'two', timer: { started: true, bankedMs: 0, runStart: null, stoppedMs: null } },
  ]);

  events.length = 0;
  clock.t = 5000;
  assert.equal(room.command({ action: 'switch', game: 'two' }), undefined);
  assert.equal(room.current, 'two');
  assert.deepEqual(events.map(strip), [
    { kind: 'switch', game: 'two', current: 'two' },
    { kind: 'timer', game: 'one', timer: { started: true, bankedMs: 3000, runStart: null, stoppedMs: null } },
    { kind: 'timer', game: 'two', timer: { started: true, bankedMs: 0, runStart: 5000, stoppedMs: null } },
  ]);
  clock.t = 6000;
  assert.deepEqual(room.snapshot('one').timer, { started: true, bankedMs: 3000, runStart: null, stoppedMs: null });
  assert.equal(room.snapshot('one').now, 6000);

  events.length = 0;
  room.command({ action: 'switch', game: 'two' }); // already current
  assert.deepEqual(events, []);

  // A finished game's clock never runs again.
  room.command({ action: 'finish' });
  room.command({ action: 'switch', game: 'one' });
  clock.t = 7000;
  room.command({ action: 'switch', game: 'two' });
  room.command({ action: 'start', game: 'two' });
  assert.deepEqual(events.map(strip), [
    { kind: 'over', game: 'two', timer: { started: true, bankedMs: 1000, runStart: null, stoppedMs: 1000 } },
    { kind: 'switch', game: 'one', current: 'one' },
    { kind: 'timer', game: 'one', timer: { started: true, bankedMs: 3000, runStart: 6000, stoppedMs: null } },
    { kind: 'switch', game: 'two', current: 'two' },
    { kind: 'timer', game: 'one', timer: { started: true, bankedMs: 4000, runStart: null, stoppedMs: null } },
  ]);

  // A game that is not added yet can be switched to; current itself is read-only.
  events.length = 0;
  room.command({ action: 'switch', game: 'three' });
  assert.deepEqual(events.map(strip), [{ kind: 'switch', game: 'three', current: 'three' }]);
  assert.equal(room.current, 'three');
  assert.equal(room.has('three'), false);
  assert.throws(() => {
    room.current = 'one';
  }, TypeError);
  assert.equal(room.current, 'three');
});

test('restart clears only that game', () => {
  const { room, clock, events } = setup();
  room.guess('乙', '小明');
  room.command({ action: 'hint', item: 'a' });
  room.command({ action: 'guess', game: 'two', text: '乙' });
  room.command({ action: 'reveal' });
  const two = room.snapshot('two');

  events.length = 0;
  clock.t = 3000;
  assert.equal(room.command({ action: 'restart' }), undefined);
  assert.deepEqual(events.map(strip), [{ kind: 'reset', game: 'one' }]);
  assert.deepEqual(room.snapshot('one'), {
    key: 'one', seq: room.seq, total: 1, found: [], latest: null, scores: [], feed: [], timer: BLANK_TIMER, now: 3000,
    over: false, revealed: false, missed: [], hints: {}, info: { note: 'fake' },
  });
  assert.deepEqual(room.snapshot('two'), { ...two, seq: room.seq, now: 3000 });

  // The cleared game can be played again from the start.
  events.length = 0;
  assert.equal(room.guess('甲', '小華').status, 'correct');
  assert.deepEqual(kinds(events), ['timer', 'found', 'over']);
});

test('restarting a game that is not on screen leaves the current game running', () => {
  const { room, clock, events } = setup();
  room.command({ action: 'start' });
  room.guess('乙', '小明');
  room.command({ action: 'guess', game: 'two', text: '乙' });
  clock.t = 2000;
  const one = room.snapshot('one');
  assert.deepEqual(one.timer, { started: true, bankedMs: 0, runStart: 1000, stoppedMs: null });
  assert.deepEqual(one.found.map((f) => f.item.id), ['b']);

  events.length = 0;
  clock.t = 3000;
  assert.equal(room.command({ action: 'restart', game: 'two' }), undefined);
  assert.deepEqual(events.map(strip), [{ kind: 'reset', game: 'two' }]);
  assert.equal(room.current, 'one');
  // The current game's clock keeps running from the same start, and its finds stay.
  assert.deepEqual(room.snapshot('one'), { ...one, seq: room.seq, now: 3000 });
  const two = room.snapshot('two');
  assert.deepEqual(two.found, []);
  assert.deepEqual(two.timer, BLANK_TIMER);
});

test('host guess is credited to LOCAL_PLAYER', () => {
  assert.equal(LOCAL_PLAYER, '本機');
  assert.equal(FEED_SIZE, 6);
  const { room } = setup();
  assert.deepEqual(room.command({ action: 'guess', text: '乙' }),
    { game: 'one', status: 'correct', gained: 2, message: '答對：B，得 2 分', found: 0, total: 1 });
  // An empty author is the host too.
  assert.equal(room.guess('乙', '').status, 'already');

  const snap = room.snapshot('one');
  assert.equal(snap.found[0].by, LOCAL_PLAYER);
  assert.deepEqual(snap.scores, [[LOCAL_PLAYER, 2]]);
  assert.deepEqual(snap.feed.map((e) => e.who), [LOCAL_PLAYER, LOCAL_PLAYER]);
  assert.equal(room.command({ action: 'guess', game: 'two', text: '甲' }).game, 'two');
  assert.deepEqual(room.snapshot('two').scores, [[LOCAL_PLAYER, 1]]);
});

test('hint levels stop at the number of hints and skip found items', () => {
  const { room, events } = setup();
  room.add({ key: 'plain', rules: plainRules, answers: ANSWERS });
  // A second counted item keeps this game open after `a` is found.
  const c = { id: 'c', name: 'C', answer: '戊', points: 1, bonus: false, hints: ['戊的提示'] };
  room.add({ key: 'wide', rules: fakeRules, answers: [...ANSWERS, c] });
  assert.equal(room.command({ action: 'hint', item: 'a' }), undefined);
  room.command({ action: 'hint', item: 'a' });
  room.command({ action: 'hint', item: 'a' });
  assert.deepEqual(events.map(strip), [
    { kind: 'hint', game: 'one', id: 'a', hints: ['第一段'] },
    { kind: 'hint', game: 'one', id: 'a', hints: ['第一段', '第二段'] },
    { kind: 'hint', game: 'one', id: 'a', hints: ['第一段', '第二段'] },
  ]);
  const snap = room.snapshot('one');
  assert.deepEqual(snap.hints, { a: ['第一段', '第二段'] });
  // Hints are free and do not start the clock.
  assert.deepEqual(snap.timer, BLANK_TIMER);

  room.command({ action: 'guess', game: 'wide', text: '甲' });
  room.command({ action: 'finish', game: 'two' });
  assert.equal(room.snapshot('wide').over, false);
  events.length = 0;
  for (const cmd of [
    { action: 'hint', game: 'wide', item: 'a' }, // found
    { action: 'hint', item: 'nope' }, // no such item
    { action: 'hint', game: 'two', item: 'a' }, // handed in
    { action: 'hint', game: 'plain', item: 'a' }, // the rules have no hints
    { action: 'hint', game: 'nowhere', item: 'a' }, // game not added
  ]) {
    assert.equal(room.command(cmd), undefined);
  }
  assert.deepEqual(events, []);
  // The same game still gives hints for an item nobody found.
  room.command({ action: 'hint', game: 'wide', item: 'c' });
  assert.deepEqual(events.map(strip), [{ kind: 'hint', game: 'wide', id: 'c', hints: ['戊的提示'] }]);
});

test('a hint for an unfound Bonus item returns undefined without events', () => {
  const { room, events } = setup();
  assert.equal(room.command({ action: 'hint', item: 'b' }), undefined);
  assert.deepEqual(events, []);
  assert.deepEqual(room.snapshot('one').hints, {});
});

test('reveal finishes first and lists every missed item', () => {
  const { room, events } = setup();
  assert.equal(room.command({ action: 'reveal' }), undefined);
  assert.deepEqual(events.map(strip), [
    { kind: 'over', game: 'one', timer: { ...BLANK_TIMER, stoppedMs: 0 } },
    { kind: 'reveal', game: 'one', missed: [A, B] },
  ]);
  const snap = room.snapshot('one');
  assert.equal(snap.over, true);
  assert.equal(snap.revealed, true);
  assert.deepEqual(snap.missed, [A, B]);

  events.length = 0;
  room.command({ action: 'reveal' });
  assert.deepEqual(events, []);

  // Already handed in: only the reveal, and found items are not missed.
  room.command({ action: 'guess', game: 'two', text: '乙' });
  room.command({ action: 'finish', game: 'two' });
  events.length = 0;
  room.command({ action: 'reveal', game: 'two' });
  assert.deepEqual(events.map(strip), [{ kind: 'reveal', game: 'two', missed: [A] }]);
});

/** The state a page would hold after applying these events to an empty game. */
function rebuild(events, game) {
  const state = { found: [], latest: null, scores: [], feed: [], timer: BLANK_TIMER, over: false, revealed: false, missed: [], hints: {} };
  for (const event of events.filter((e) => e.game === game)) {
    if (event.kind === 'found') {
      state.found.push({ item: event.entry.item, by: event.entry.who, at: event.at });
      state.latest = event.entry.item.id;
      state.scores = event.scores;
    }
    if (['found', 'already', 'wrong'].includes(event.kind)) state.feed = [event.entry, ...state.feed].slice(0, FEED_SIZE);
    if (event.kind === 'timer' || event.kind === 'over') state.timer = event.timer;
    if (event.kind === 'over') state.over = true;
    if (event.kind === 'reveal') {
      state.revealed = true;
      state.missed = event.missed;
    }
    if (event.kind === 'hint') state.hints[event.id] = event.hints;
  }
  return state;
}

test('snapshot rebuilds the state the events described', () => {
  const { room, clock, events } = setup();
  room.guess('乙', '小明');
  clock.t = 1500;
  for (let i = 1; i <= 7; i += 1) room.guess(`錯${i}`, '小華');
  room.guess(HINT_TEXT, '小華');
  room.command({ action: 'hint', item: 'a' });
  room.command({ action: 'hint', item: 'a' });
  clock.t = 4000;
  room.command({ action: 'reveal' });

  const snap = room.snapshot('one');
  assert.deepEqual(Object.keys(snap).sort(),
    ['feed', 'found', 'hints', 'info', 'key', 'latest', 'missed', 'now', 'over', 'revealed', 'scores', 'seq', 'timer', 'total']);
  for (const [key, value] of Object.entries(rebuild(events, 'one'))) assert.deepEqual(snap[key], value, key);
  assert.equal(snap.feed.length, FEED_SIZE);
  assert.deepEqual(snap.feed[0].hint, HINT);
  assert.equal(snap.key, 'one');
  assert.equal(snap.total, 1);
  assert.equal(snap.now, 4000);
  assert.deepEqual(snap.info, { note: 'fake' });
  assert.equal(room.snapshot('plain'), null);

  // Changing a snapshot or an event does not change the room.
  const kept = structuredClone(snap);
  snap.found[0].item.name = 'X';
  snap.found.length = 0;
  snap.scores[0][1] = 99;
  snap.feed[0].text = 'X';
  snap.timer.bankedMs = 99;
  snap.missed[0].name = 'X';
  snap.hints.a.push('X');
  snap.info.note = 'X';
  events.find((e) => e.kind === 'found').entry.item.name = 'X';
  assert.deepEqual(room.snapshot('one'), kept);
});

test('check is true for found answers too', () => {
  const { room, events } = setup();
  assert.equal(room.check('甲'), true);
  assert.equal(room.check('乙'), true);
  assert.equal(room.check(HINT_TEXT), false); // a hint is not an answer
  assert.equal(room.check('丁'), false);
  assert.deepEqual(events, []);
  room.guess('乙', '小明');
  assert.equal(room.check('乙'), true);
});

test('seq increases across games', () => {
  const { room, events } = setup();
  room.guess('乙', '小明');
  room.command({ action: 'guess', game: 'two', text: '乙' });
  room.command({ action: 'switch', game: 'two' });
  room.command({ action: 'restart', game: 'one' });
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.ok(events.every((e) => e.type === 'event'));
  assert.deepEqual(events.map((e) => e.game), ['one', 'one', 'two', 'two', 'two', 'one', 'two', 'one']);
});

test('a listener that throws does not stop the room or other listeners', (t) => {
  const error = t.mock.method(console, 'error', () => {});
  const room = createLocalRoom({ current: 'one', now: () => 0 });
  room.add({ key: 'one', rules: fakeRules, answers: ANSWERS });
  room.subscribe(() => {
    throw new Error('listener failed');
  });
  const seen = [];
  const unsubscribe = room.subscribe((event) => seen.push(event.kind));
  assert.equal(room.guess('乙', '小明').status, 'correct');
  assert.deepEqual(seen, ['timer', 'found']);
  assert.equal(error.mock.callCount(), 2);

  unsubscribe();
  room.guess('丁', '小明');
  assert.deepEqual(seen, ['timer', 'found']);
  assert.equal(room.snapshot('one').feed.length, 2);
});

test('guess and check before the current game is added', () => {
  const room = createLocalRoom({ current: 'later', now: () => 0 });
  const events = [];
  room.subscribe((event) => events.push(event));
  assert.equal(room.has('later'), false);
  assert.deepEqual(room.guess('甲', '小明'), { game: 'later', status: 'wrong', gained: 0, message: '', found: 0, total: 0 });
  assert.equal(room.check('甲'), false);
  assert.equal(room.snapshot('later'), null);
  assert.equal(room.command({ action: 'finish' }), undefined);
  assert.deepEqual(events, []);

  room.add({ key: 'later', rules: fakeRules, answers: ANSWERS });
  assert.equal(room.has('later'), true);
  assert.equal(room.check('甲'), true);
  assert.equal(room.guess('甲', '小明').status, 'correct');
});

test('an unknown command action throws', () => {
  const { room } = setup();
  assert.throws(() => room.command({ action: 'jump' }), /unknown room action: jump/);
});

test('the real universities rules score 政大 for 甲', () => {
  const answers = JSON.parse(readFileSync('games/universities/answers.json', 'utf8'));
  const room = createLocalRoom({ current: 'universities' });
  room.add({ key: 'universities', rules: universities, answers });
  assert.deepEqual(room.guess('政大', '甲'),
    { game: 'universities', status: 'correct', gained: 1, message: '✓ 國立政治大學', found: 1, total: 139 });
});

test('hostName credits host guesses', () => {
  const room = createLocalRoom({ current: 'one', now: () => 1000, hostName: '主持人' });
  room.add({ key: 'one', rules: fakeRules, answers: ANSWERS });
  assert.equal(room.command({ action: 'guess', text: '甲' }).status, 'correct');
  assert.deepEqual(room.snapshot('one').scores, [['主持人', 1]]);
  room.add({ key: 'two', rules: fakeRules, answers: ANSWERS });
  assert.equal(room.guess('乙', '').status, 'wrong'); // game one is handed in
  assert.equal(room.command({ action: 'guess', game: 'two', text: '乙' }).status, 'correct');
  assert.deepEqual(room.snapshot('two').scores, [['主持人', 2]]);
});

test('revealItem decorates every item the room sends', () => {
  const room = createLocalRoom({
    current: 'one', now: () => 1000, revealItem: (key, item) => ({ ...item, tag: key }),
  });
  room.add({ key: 'one', rules: fakeRules, answers: ANSWERS });
  const events = [];
  room.subscribe((event) => events.push(event));
  room.guess('乙', '小明');
  room.guess('乙', '小華');
  assert.equal(events.find((e) => e.kind === 'found').entry.item.tag, 'one');
  assert.equal(events.find((e) => e.kind === 'already').entry.item.tag, 'one');
  room.command({ action: 'reveal' });
  assert.equal(events.find((e) => e.kind === 'reveal').missed[0].tag, 'one');
  const snap = room.snapshot('one');
  assert.equal(snap.found[0].item.tag, 'one');
  assert.equal(snap.feed[0].item.tag, 'one');
  assert.equal(snap.missed[0].tag, 'one');
});

test('snapshot carries the room seq', () => {
  const { room } = setup();
  room.guess('丁', '小明');
  room.guess('丁', '小明');
  assert.equal(room.seq, 3); // the timer start counts as an event
  assert.equal(room.snapshot('one').seq, room.seq);
  assert.equal(createLocalRoom({ current: 'x' }).seq, 0);
});

test('exportState survives JSON and restore gives the same room', () => {
  const c = { id: 'c', name: 'C', answer: '戊', points: 1, bonus: false, hints: ['戊的提示'] };
  const build = () => {
    const clock = { t: 1000 };
    const room = createLocalRoom({
      current: 'one', now: () => clock.t, hostName: '主持人', revealItem: (key, item) => ({ ...item, tag: key }),
    });
    room.add({ key: 'one', rules: fakeRules, answers: ANSWERS });
    room.add({ key: 'two', rules: fakeRules, answers: [...ANSWERS, c] });
    room.add({ key: 'three', rules: fakeRules, answers: [...ANSWERS, c] });
    const events = [];
    room.subscribe((event) => events.push(event));
    return { room, clock, events };
  };
  const first = build();
  const { room, clock } = first;
  room.guess('乙', '小明');
  clock.t = 2000;
  room.guess('乙', '小華');
  room.guess('丁', '小華');
  room.command({ action: 'hint', item: 'a' });
  clock.t = 3500;
  room.command({ action: 'switch', game: 'two' });
  clock.t = 4000;
  room.command({ action: 'guess', text: '甲' });
  room.command({ action: 'hint', item: 'c' });
  room.command({ action: 'switch', game: 'three' });
  clock.t = 5000;
  room.command({ action: 'start' });
  room.command({ action: 'finish', game: 'one' });
  room.command({ action: 'reveal', game: 'one' });
  clock.t = 6000;
  room.command({ action: 'reveal', game: 'two' });
  clock.t = 7000; // the timer of game three is running here

  const state = JSON.parse(JSON.stringify(room.exportState()));
  assert.equal(state.version, 1);
  assert.equal(state.games.one.revealed, true);
  assert.equal(state.games.one.missed[0].tag, 'one');
  assert.notEqual(state.games.three.timer.runStart, null);

  const second = build();
  second.clock.t = 7000;
  second.room.restore(state);
  for (const key of ['one', 'two', 'three']) assert.deepEqual(second.room.snapshot(key), room.snapshot(key));
  assert.equal(second.room.current, 'three');
  assert.equal(second.room.seq, room.seq);
  assert.deepEqual(second.events, []);

  first.events.length = 0;
  const same = [];
  for (const [t, cmd] of [
    [7500, { action: 'guess', text: '戊' }],
    [8000, { action: 'switch', game: 'two' }],
    [8500, { action: 'restart', game: 'two' }],
    [9000, { action: 'switch', game: 'three' }],
    [9500, { action: 'hint', item: 'c' }],
    [10000, { action: 'finish' }],
    [10500, { action: 'reveal' }],
  ]) {
    first.clock.t = t;
    second.clock.t = t;
    same.push(room.command(cmd));
    assert.deepEqual(second.room.command(cmd), same.at(-1));
  }
  assert.ok(first.events.length >= 7);
  assert.deepEqual(second.events, first.events);
  for (const key of ['one', 'two', 'three']) assert.deepEqual(second.room.snapshot(key), room.snapshot(key));
});

test('a malformed state throws and leaves the room as it was', () => {
  const { room, clock } = setup();
  clock.t = 2000;
  room.guess('乙', '小明');
  room.command({ action: 'switch', game: 'two' });
  const good = JSON.parse(JSON.stringify(room.exportState()));
  room.command({ action: 'hint', item: 'a' });
  room.guess('乙', '小華');
  const before = { one: room.snapshot('one'), two: room.snapshot('two'), current: room.current, seq: room.seq };

  const broken = [
    ['game two found not iterable', { ...good, games: { ...good.games, two: { ...good.games.two, found: 5 } } }],
    ['game two hintLevel missing', { ...good, games: { ...good.games, two: { ...good.games.two, hintLevel: undefined } } }],
    ['game two timer missing', { ...good, games: { ...good.games, two: { ...good.games.two, timer: null } } }],
    ['seq missing', { ...good, seq: undefined }],
    ['seq negative', { ...good, seq: -1 }],
    ['current not added', { ...good, current: 'nowhere' }],
  ];
  for (const [label, state] of broken) {
    assert.throws(() => room.restore(state), Error, label);
    assert.deepEqual(room.snapshot('one'), before.one, label);
    assert.deepEqual(room.snapshot('two'), before.two, label);
    assert.equal(room.current, before.current, label);
    assert.equal(room.seq, before.seq, label);
  }
});

test('restore rejects another version', () => {
  const { room } = setup();
  assert.throws(() => room.restore({ version: 2 }), /unsupported room state version/);
});
