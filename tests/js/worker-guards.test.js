import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('worker code never uses setTimeout or setInterval', () => {
  for (const file of readdirSync('worker').filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(join('worker', file), 'utf8');
    assert.doesNotMatch(text, /\bset(Timeout|Interval)\s*\(/, file);
  }
});