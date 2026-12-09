import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLocalRoom } from '../../games/shared/localroom.js';
import { applyEvent } from '../../games/shared/snapshots.js';
import universities from '../../games/universities/rules.js';
import livehouses from '../../games/livehouses/rules.js';
import festivals from '../../games/festivals/rules.js';

const RULES = { universities, livehouses, festivals };
const KEYS = Object.keys(RULES);
const answersOf = (key) => JSON.parse(readFileSync(`games/${key}/answers.json`, 'utf8'));

function buildRoom(current) {
  const clock = { t: 1000 };
  const room = createLocalRoom({ current, now: () => clock.t });
  for (const key of KEYS) room.add({ key, rules: RULES[key], answers: answersOf(key) });
  return { room, clock };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

const withoutNow = ({ now, ...rest }) => rest;

// Ids whose own name is a correct guess, plus one id that has hints (when the game has any).
function pickGuessable(key) {
  const rules = RULES[key];
  const index = rules.build(answersOf(key));
  const ok = [];
  for (const id of rules.ids(index)) {
    const { name } = rules.reveal(index, id);
    if (rules.counted(index, id) && rules.match(index, name)?.id === id) ok.push({ id, name });
  }
  const hinted = typeof rules.hints === 'function'
    ? ok.find(({ id }) => rules.hints(index, id).length > 1)
    : undefined;
  return { ok, hinted };
}

for (const key of KEYS) {
  test(`replaying the events gives the room's snapshot (${key})`, () => {
    const { room, clock } = buildRoom(key);
    const other = KEYS.find((k) => k !== key);
    const { ok, hinted } = pickGuessable(key);
    const [a, b, c] = ok.filter((entry) => entry.id !== hinted?.id);
    let replayed = room.snapshot(key);
    const events = [];
    let checked = 0;
    const mismatches = []; // the room swallows listener errors, so collect and assert afterwards
    // Compare after every event of this game, while the room is in the state that event describes.
    room.subscribe((event) => {
      events.push(event);
      if (event.game !== key) return;
      replayed = applyEvent(replayed, event);
      const actual = withoutNow(room.snapshot(key));
      // A switch event leaves the snapshot (and its seq) untouched by design.
      if (event.kind === 'switch') actual.seq = replayed.seq;
      try {
        assert.deepEqual(withoutNow(replayed), actual, `snapshot differs after a ${event.kind} event (seq ${event.seq})`);
      } catch (err) {
        mismatches.push(err);
      }
      checked += 1;
    });

    room.guess(a.name, '甲');
    clock.t += 500;
    room.guess(a.name, '甲'); // already
    room.guess('這不是任何答案zzz', '乙'); // wrong
    room.command({ action: 'start' });
    clock.t += 700;
    room.command({ action: 'switch', game: other }); // pauses this game's timer
    clock.t += 900;
    room.command({ action: 'switch', game: key }); // resumes it
    if (hinted) {
      room.command({ action: 'hint', item: hinted.id });
      room.command({ action: 'hint', item: hinted.id });
    }
    clock.t += 300;
    room.guess(b.name, '乙');
    room.command({ action: 'finish' });
    room.command({ action: 'reveal' });
    room.command({ action: 'restart' });
    clock.t += 200;
    room.guess(c.name, '丙');

    const kinds = new Set(events.filter((e) => e.game === key).map((e) => e.kind));
    for (const kind of ['found', 'already', 'wrong', 'timer', 'over', 'reveal', 'reset']) {
      assert.ok(kinds.has(kind), `script should produce a ${kind} event`);
    }
    if (hinted) assert.ok(kinds.has('hint'));
    assert.ok(events.some((e) => e.kind === 'switch'));

    assert.deepEqual(mismatches, []);
    assert.ok(checked >= 10, 'every event of the game should have been compared');
  });
}

test('replay also matches mid-script, after the round is revealed', () => {
  const { room } = buildRoom('universities');
  const { ok } = pickGuessable('universities');
  const first = room.snapshot('universities');
  const events = [];
  room.subscribe((event) => events.push(event));
  room.guess(ok[0].name);
  room.command({ action: 'reveal' });
  const replayed = events.reduce(applyEvent, first);
  assert.deepEqual(withoutNow(replayed), withoutNow(room.snapshot('universities')));
  assert.equal(replayed.revealed, true);
});

test('applyEvent does not change its input', () => {
  const { room } = buildRoom('universities');
  const { ok } = pickGuessable('universities');
  const frozen = deepFreeze(structuredClone(room.snapshot('universities')));
  const events = [];
  room.subscribe((event) => events.push(event));
  room.guess(ok[0].name);
  room.guess(ok[0].name);
  room.guess('這不是任何答案zzz');
  room.command({ action: 'reveal' });
  room.command({ action: 'restart' });
  let snap = frozen;
  for (const event of events.filter((e) => e.game === 'universities')) {
    snap = deepFreeze(applyEvent(snap, deepFreeze(structuredClone(event))));
  }
  assert.notEqual(snap, frozen);
});

test('events of another game or switch leave the snapshot as it is', () => {
  const { room } = buildRoom('universities');
  const snap = room.snapshot('universities');
  assert.equal(applyEvent(snap, { type: 'event', seq: 9, game: 'festivals', kind: 'over', timer: {} }), snap);
  assert.equal(applyEvent(snap, { type: 'event', seq: 9, game: 'universities', kind: 'switch', current: 'universities' }), snap);
});
