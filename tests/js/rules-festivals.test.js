import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import rules from '../../games/festivals/rules.js';

const answers = JSON.parse(readFileSync('games/festivals/answers.json', 'utf8'));
const index = rules.build(answers);

test('key matches the shell game code', () => assert.equal(rules.key, 'festivals'));
test('answers resolve, ignoring the 台/臺 variant', () => {
  assert.deepEqual(rules.match(index, '野台開唱'), { id: 'FE-A-001' });
  assert.deepEqual(rules.match(index, '野臺開唱'), { id: 'FE-A-001' });
});
test('unknown text is no match', () => assert.equal(rules.match(index, '不存在的音樂祭'), null));
test('ids keep file order, 124 in all and 106 counted', () => {
  const ids = rules.ids(index);
  assert.equal(ids.length, 124);
  assert.deepEqual(ids, answers.map((item) => item.id));
  assert.equal(ids.filter((id) => rules.counted(index, id)).length, 106);
});
test('Bonus festivals are worth 2 and not counted, the rest 1 and counted', () => {
  assert.equal(rules.points(index, 'FE-A-014'), 2);
  assert.equal(rules.counted(index, 'FE-A-014'), false);
  assert.equal(rules.points(index, 'FE-A-001'), 1);
  assert.equal(rules.counted(index, 'FE-A-001'), true);
});
test('every festival has three hints, returned as a copy', () => {
  for (const id of rules.ids(index)) assert.equal(rules.hints(index, id).length, 3, id);
  rules.hints(index, 'FE-A-001').push('extra');
  assert.equal(rules.hints(index, 'FE-A-001').length, 3);
});
test('reveal drops answers and hints and keeps what the page draws', () => {
  const item = rules.reveal(index, 'FE-A-002');
  assert.equal(item.image, 'img/FE-A-002.webp');
  assert.equal('answers' in item, false);
  assert.equal('hints' in item, false);
  for (const key of ['bonus', 'lat', 'lon', 'genre', 'status', 'image_pos']) assert.ok(key in item, key);
  assert.equal(rules.reveal(index, 'FE-A-014').bonus, true);
});
test('reveal returns a copy that cannot change the index', () => {
  const item = rules.reveal(index, 'FE-A-001');
  item.name = 'changed';
  assert.equal(rules.reveal(index, 'FE-A-001').name, '野台開唱');
});
test('describe keeps the page wording', () => {
  assert.equal(rules.describe(index, { status: 'wrong', text: '某某' }), '「某某」不在名單上');
  assert.equal(rules.describe(index, { status: 'already', id: 'FE-A-001', text: 'x' }), '已經收過這條手環：野台開唱');
  assert.equal(rules.describe(index, { status: 'correct', id: 'FE-A-001', gained: 1, text: 'x' }), '答對：野台開唱，得 1 分');
  const bonus = rules.reveal(index, 'FE-A-014').name;
  assert.equal(rules.describe(index, { status: 'correct', id: 'FE-A-014', gained: 2, text: 'x' }), `答對 Bonus 題：${bonus}，得 2 分`);
});
test('an answer shared by two items is not an answer', () => {
  const shared = rules.build([
    { id: 'a', name: '甲', bonus: false, answers: ['同名', '甲專用'], hints: ['1', '2', '3'] },
    { id: 'b', name: '乙', bonus: false, answers: ['同名', '乙專用'], hints: ['1', '2', '3'] },
  ]);
  assert.equal(rules.match(shared, '同名'), null);
  assert.deepEqual(rules.match(shared, '甲專用'), { id: 'a' });
  assert.deepEqual(rules.match(shared, '乙專用'), { id: 'b' });
});
