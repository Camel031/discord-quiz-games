import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLocalRoom } from '../../games/shared/localroom.js';
import { handleChat } from '../../worker/chat.js';

// The fixture is served as games/fake/rules.js, so its import of ../shared/norm.js only resolves
// there. Load it from a data: URL with that import made absolute.
const normUrl = new URL('../../games/shared/norm.js', import.meta.url).href;
const source = readFileSync(new URL('../fixtures/fake_game/rules.js', import.meta.url), 'utf8')
  .replace("'../shared/norm.js'", JSON.stringify(normUrl));
const { default: rules } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const answers = JSON.parse(readFileSync(new URL('../fixtures/fake_game/answers.json', import.meta.url), 'utf8'));

function makeRoom() {
  const room = createLocalRoom({ current: 'fake' });
  room.add({ key: 'fake', rules, answers });
  return room;
}

const say = (room, content) => handleChat(room, { authorId: '1', name: 'alice', content });

test('one message with two answers gives two results', async () => {
  const room = makeRoom();
  const out = await say(room, '甲 乙');
  assert.deepEqual(out.guesses.map((g) => g.text), ['甲', '乙']);
  assert.deepEqual(out.guesses.map((g) => g.result.status), ['correct', 'correct']);
  assert.deepEqual(out.statuses, ['correct']);
});

test('the same answer twice in one message is sent once', async () => {
  const room = makeRoom();
  const out = await say(room, '甲 甲');
  assert.equal(out.guesses.length, 1);
  assert.deepEqual(out.statuses, ['correct']);
});

test('a command is not a guess', async () => {
  const room = makeRoom();
  assert.deepEqual(await say(room, '!rank'), { guesses: [], statuses: [], completed: false });
});

test('a wrong answer gives wrong', async () => {
  const room = makeRoom();
  const out = await say(room, '丙');
  assert.deepEqual(out.statuses, ['wrong']);
  assert.equal(out.completed, false);
});

test('statuses come in the order correct, already, wrong, each once', async () => {
  const room = makeRoom();
  await say(room, '甲');
  const out = await say(room, '丙 丁 甲 乙');
  assert.deepEqual(out.statuses, ['correct', 'already', 'wrong']);
});

test('only the message that unlocks the last item completes the game', async () => {
  const room = makeRoom();
  assert.equal((await say(room, '甲')).completed, false);
  assert.equal((await say(room, '甲')).completed, false);
  assert.equal((await say(room, '乙')).completed, true);
  // The game is over now, so a later message cannot complete it again.
  assert.equal((await say(room, '乙')).completed, false);
});

test('a message with too many words is ignored', async () => {
  const room = makeRoom();
  const out = await say(room, Array(11).fill('甲').join(' '));
  assert.deepEqual(out.guesses, []);
  assert.equal(room.guess('甲', 'x').status, 'correct');
});

test('the author name goes to the room', async () => {
  const room = makeRoom();
  await handleChat(room, { authorId: '9', name: 'zed', content: '甲' });
  assert.deepEqual(room.snapshot('fake').scores, [['zed', 1]]);
});
