import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import rules from '../../games/universities/rules.js';

const answers = JSON.parse(readFileSync('games/universities/answers.json', 'utf8'));
const index = rules.build(answers);

test('key matches the shell game code', () => assert.equal(rules.key, 'universities'));
test('common names resolve', () => assert.deepEqual(rules.match(index, '政大'), { id: '0001' }));
test('match ignores spacing and case', () => assert.deepEqual(rules.match(index, ' 國立 政治大學 '), { id: '0001' }));
test('unknown text is no match', () => assert.equal(rules.match(index, '不存在大學'), null));
test('ids keep file order and count 139', () => {
  const ids = rules.ids(index);
  assert.equal(ids.length, 139);
  assert.deepEqual(ids, answers.map((item) => item.id));
});
test('every item is worth one counted point', () => {
  for (const id of rules.ids(index)) {
    assert.equal(rules.points(index, id), 1);
    assert.equal(rules.counted(index, id), true);
  }
});
test('reveal drops the aliases', () => {
  const item = rules.reveal(index, '0001');
  assert.equal(item.name, '國立政治大學');
  assert.equal('aliases' in item, false);
});
test('reveal returns a copy that cannot change the index', () => {
  const item = rules.reveal(index, '0001');
  item.name = 'changed';
  assert.equal(rules.reveal(index, '0001').name, '國立政治大學');
});
test('describe keeps the page wording', () => {
  assert.equal(rules.describe(index, { status: 'correct', id: '0001', gained: 1, text: '政大' }), '✓ 國立政治大學');
  assert.equal(rules.describe(index, { status: 'already', id: '0001', text: '政大' }), '已經劃記過：國立政治大學');
  assert.equal(rules.describe(index, { status: 'wrong', text: '某某' }), '「某某」不在名單上');
});
test('an answer shared by two items is not an answer', () => {
  const shared = rules.build([
    { id: 'a', name: '甲', aliases: ['同名', '甲專用'] },
    { id: 'b', name: '乙', aliases: ['同名', '乙專用'] },
  ]);
  assert.equal(rules.match(shared, '同名'), null);
  assert.deepEqual(rules.match(shared, '甲專用'), { id: 'a' });
  assert.deepEqual(rules.match(shared, '乙專用'), { id: 'b' });
});
test('the shared common names resolve', () => {
  const cases = [
    ['台大', '國立臺灣大學'], ['臺大', '國立臺灣大學'], ['師大', '國立臺灣師範大學'],
    ['交大', '國立陽明交通大學'], ['北科', '國立臺北科技大學'], ['台科大', '國立臺灣科技大學'],
    ['長庚', '長庚大學'], ['長庚科大', '長庚科技大學'], ['中華', '中華大學'],
    ['中華科大', '中華科技大學'], ['朝陽', '朝陽科技大學'], ['馬偕護專', '馬偕醫護管理專科學校'],
    ['馬偕醫', '馬偕醫學大學'], ['耕莘', '耕莘健康管理專科學校'], ['南台', '南臺科技大學'],
    ['淡江大學', '淡江大學'],
  ];
  for (const [alias, name] of cases) {
    const hit = rules.match(index, alias);
    assert.ok(hit, alias);
    assert.equal(rules.reveal(index, hit.id).name, name, alias);
  }
});
