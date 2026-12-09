import { env } from 'cloudflare:workers';
import { expect, test } from 'vitest';

test('tests never see a real Discord token', () => {
  expect(env.DISCORD_TOKEN).toBe('');
});

test('dev mode is on under test', () => {
  expect(env.DEV_MODE).toBe('1');
});