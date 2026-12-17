import { env, exports } from 'cloudflare:workers';
import { beforeAll, expect, test } from 'vitest';
import { applySchema } from './helpers.js';

// Room routes look the code up in D1.
beforeAll(() => applySchema(env.DB));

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

function expectFrameHeaders(res) {
  expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self'");
}

test('worker-first 404 carries the frame headers', async () => {
  const res = await get('/r/abcdefghij');
  expect(res.status).toBe(404);
  expectFrameHeaders(res);
});

test('assets forwarded by the worker carry the frame headers', async () => {
  const res = await get('/universities/public.json');
  expect(res.status).toBe(200);
  expectFrameHeaders(res);
});

test('worker-first paths are not static files', async () => {
  expect((await get('/r/abcdefghij')).status).toBe(404);
  expect((await get('/dev/rooms')).status).toBe(404);
});

test('the policy pages are served with the frame headers', async () => {
  for (const page of ['privacy', 'terms', 'credits']) {
    const res = await get(`/about/${page}.html`);
    expect(res.status).toBe(200);
    expectFrameHeaders(res);
    expect(await res.text()).toContain('<html lang="zh-Hant">');
  }
});

test('shell has the public footer links, hidden until public mode is known', async () => {
  const res = await get('/shell/');
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toMatch(/<footer id="publicFooter"[^>]* hidden[ >]/);
  for (const page of ['privacy', 'terms', 'credits']) expect(html).toContain(`href="/about/${page}.html"`);
});
