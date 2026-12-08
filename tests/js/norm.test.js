import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { norm } from '../../games/shared/norm.js';

test('norm matches the shared cases', () => {
  const cases = JSON.parse(readFileSync('games/shared/norm_cases.json', 'utf8'));
  assert.ok(cases.length > 0);
  for (const [raw, expected] of cases) assert.equal(norm(raw), expected, raw);
});
