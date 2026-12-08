import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import rules from '../../games/livehouses/rules.js';

const answers = JSON.parse(readFileSync('games/livehouses/answers.json', 'utf8'));
const index = rules.build(answers);

test('key matches the shell game code', () => assert.equal(rules.key, 'livehouses'));
test('branch names resolve, ignoring spacing and case', () => {
  assert.deepEqual(rules.match(index, 'Legacy台中'), { id: 'LH-C-001' });
  assert.deepEqual(rules.match(index, 'legacy 台中'), { id: 'LH-C-001' });
});
test('a brand name alone returns a hint, never an answer', () => {
  assert.deepEqual(rules.match(index, 'Legacy'), { hint: '請打分店名，例如 LegacyMAX' });
  for (const brand of Object.keys(answers.brands)) {
    const hit = rules.match(index, brand);
    assert.equal(hit && 'id' in hit, false, brand);
  }
});
test('unknown text is no match', () => assert.equal(rules.match(index, '不存在的場地'), null));
test('ids keep file order and count 143', () => {
  const ids = rules.ids(index);
  assert.equal(ids.length, 143);
  assert.deepEqual(ids, answers.venues.map((venue) => venue.id));
});
test('every venue is worth one counted point', () => {
  for (const id of rules.ids(index)) {
    assert.equal(rules.points(index, id), 1);
    assert.equal(rules.counted(index, id), true);
  }
});
test('every venue has three hints, returned as a copy', () => {
  for (const id of rules.ids(index)) assert.equal(rules.hints(index, id).length, 3, id);
  rules.hints(index, 'LH-C-001').push('extra');
  assert.equal(rules.hints(index, 'LH-C-001').length, 3);
});
test('reveal adds a label and drops answers and hints', () => {
  const venue = rules.reveal(index, 'LH-C-001');
  assert.equal(venue.name, 'Legacy Taichung');
  assert.equal(venue.label, 'Legacy Taichung');
  assert.equal('answers' in venue, false);
  assert.equal('hints' in venue, false);
});
test('reveal returns a copy that cannot change the index', () => {
  const venue = rules.reveal(index, 'LH-C-001');
  venue.name = 'changed';
  assert.equal(rules.reveal(index, 'LH-C-001').name, 'Legacy Taichung');
});
test('all labels are different', () => {
  const labels = rules.ids(index).map((id) => rules.reveal(index, id).label);
  assert.equal(new Set(labels).size, labels.length);
});
test('long names shorten to a readable label', () => {
  const venue = answers.venues.find((v) => v.name.includes("B'IN LIVE SPACE"));
  assert.ok(venue);
  assert.equal(rules.reveal(index, venue.id).label, '必應創造展演空間');
});
test('info carries the brand example text the page showed', () => {
  assert.deepEqual(rules.info(index), { brandExample: '，例如 ClashKaohsiung' });
});
test('describe keeps the page wording', () => {
  assert.equal(rules.describe(index, { status: 'wrong', text: '某某' }), '「某某」不在名單上');
  assert.equal(rules.describe(index, { status: 'already', id: 'LH-C-001', text: 'x' }), '已經收過這張票根：Legacy Taichung');
  assert.equal(rules.describe(index, { status: 'correct', id: 'LH-C-001', gained: 1, text: 'x' }), '答對：Legacy Taichung，得 1 分');
});
test('an answer shared by two items is not an answer', () => {
  const shared = rules.build({
    venues: [
      { id: 'a', name: '甲', answers: ['同名', '甲專用'], hints: ['1', '2', '3'] },
      { id: 'b', name: '乙', answers: ['同名', '乙專用'], hints: ['1', '2', '3'] },
    ],
    brands: {},
  });
  assert.equal(rules.match(shared, '同名'), null);
  assert.deepEqual(rules.match(shared, '甲專用'), { id: 'a' });
  assert.deepEqual(rules.match(shared, '乙專用'), { id: 'b' });
});
