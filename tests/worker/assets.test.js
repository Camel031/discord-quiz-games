import { exports } from 'cloudflare:workers';
import { expect, test } from 'vitest';

const get = (path) => exports.default.fetch('http://example.com' + path);

test('public data is served', async () => {
  expect((await get('/universities/public.json')).status).toBe(200);
});

test('answer data is not served', async () => {
  for (const key of ['universities', 'festivals', 'livehouses']) {
    expect((await get(`/${key}/answers.json`)).status).toBe(404);
  }
});

test('festival images go through the worker', async () => {
  expect((await get('/festivals/img/FE-A-002.webp')).status).toBe(404);
});

test('worker-first paths are not static files', async () => {
  expect((await get('/r/abcdefghij')).status).toBe(404);
  expect((await get('/dev/rooms')).status).toBe(404);
});