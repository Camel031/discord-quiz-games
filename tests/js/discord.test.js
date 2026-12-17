import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_BASE,
  USER_AGENT,
  createDiscordClient,
  createRecorder,
  devRecorder,
  getDiscord,
} from '../../worker/discord.js';

function fakeFetch(response) {
  const requests = [];
  const impl = async (url, init) => {
    requests.push({ url, init });
    return response;
  };
  return { impl, requests };
}

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

test('addReaction PUTs the encoded emoji with bot auth and user agent', async () => {
  const f = fakeFetch(new Response(null, { status: 204 }));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  const result = await client.addReaction('1', '2', '✅');
  assert.equal(result.ok, true);
  assert.equal(f.requests[0].url, `${API_BASE}/channels/1/messages/2/reactions/%E2%9C%85/@me`);
  assert.equal(f.requests[0].init.method, 'PUT');
  assert.equal(f.requests[0].init.headers.Authorization, 'Bot t');
  assert.equal(f.requests[0].init.headers['User-Agent'], USER_AGENT);
});

test('postMessage disables all mentions', async () => {
  const f = fakeFetch(jsonResponse(200, { id: '9' }));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  const result = await client.postMessage('1', 'hi @everyone');
  assert.deepEqual(result, { ok: true, data: { id: '9' } });
  assert.equal(f.requests[0].url, `${API_BASE}/channels/1/messages`);
  assert.equal(f.requests[0].init.method, 'POST');
  const body = JSON.parse(f.requests[0].init.body);
  assert.equal(body.content, 'hi @everyone');
  assert.deepEqual(body.allowed_mentions, { parse: [] });
});

test('editOriginal and followUp use the webhook routes', async () => {
  const f = fakeFetch(jsonResponse(200, {}));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  await client.editOriginal('tok', { content: 'a' });
  await client.followUp('tok', { content: 'b' });
  assert.equal(f.requests[0].url, `${API_BASE}/webhooks/app/tok/messages/@original`);
  assert.equal(f.requests[0].init.method, 'PATCH');
  assert.equal(f.requests[1].url, `${API_BASE}/webhooks/app/tok`);
  assert.equal(f.requests[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(f.requests[1].init.body).allowed_mentions, { parse: [] });
});

test('getGatewayBot GETs the gateway info', async () => {
  const f = fakeFetch(jsonResponse(200, { url: 'wss://x' }));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  const result = await client.getGatewayBot();
  assert.deepEqual(result, { ok: true, data: { url: 'wss://x' } });
  assert.equal(f.requests[0].url, `${API_BASE}/gateway/bot`);
  assert.equal(f.requests[0].init.method, 'GET');
});

test('getGuild, getChannel and getThreadMember GET their routes', async () => {
  const f = fakeFetch(jsonResponse(200, { id: '1' }));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  assert.deepEqual(await client.getGuild('g1'), { ok: true, data: { id: '1' } });
  await client.getChannel('c1');
  await client.getThreadMember('c1', 'u1');
  assert.deepEqual(
    f.requests.map((r) => [r.init.method, r.url]),
    [
      ['GET', `${API_BASE}/guilds/g1`],
      ['GET', `${API_BASE}/channels/c1`],
      ['GET', `${API_BASE}/channels/c1/thread-members/u1`],
    ],
  );
});

test('recorder respondWith changes the answer and clear restores it', async () => {
  const r = createRecorder();
  r.respondWith('getChannel', async (id) => ({ ok: true, data: { id } }));
  assert.deepEqual(await r.getChannel('c9'), { ok: true, data: { id: 'c9' } });
  assert.deepEqual(r.calls, [{ method: 'getChannel', args: ['c9'] }]);
  r.clear();
  assert.deepEqual(await r.getChannel('c9'), { ok: true, data: {} });
  assert.deepEqual(await r.getGuild('g'), { ok: true, data: {} });
  assert.deepEqual(await r.getThreadMember('c', 'u'), { ok: true, data: {} });
});

test('429 with rate limit headers gives retryAfterMs', async () => {
  const f = fakeFetch(
    new Response('{}', { status: 429, headers: { 'Retry-After': '1.5', 'X-RateLimit-Bucket': 'b' } }),
  );
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  const result = await client.addReaction('1', '2', 'x');
  assert.deepEqual(result, { ok: false, status: 429, retryAfterMs: 1500 });
});

test('429 without rate limit headers is blocked', async () => {
  const f = fakeFetch(new Response('{}', { status: 429, headers: { 'Retry-After': '5' } }));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  const result = await client.addReaction('1', '2', 'x');
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.equal(result.blocked, true);
});

test('other failures log status and path but never the token', async () => {
  const f = fakeFetch(new Response('{}', { status: 403 }));
  const client = createDiscordClient({ token: 'sekrit', appId: 'app', fetchImpl: f.impl });
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  let result;
  try {
    result = await client.postMessage('1', 'x');
  } finally {
    console.error = orig;
  }
  assert.deepEqual(result, { ok: false, status: 403 });
  assert.equal(logged.length, 1);
  assert.match(logged[0], /403/);
  assert.match(logged[0], /channels\/1\/messages/);
  assert.ok(!logged[0].includes('sekrit'));
});

test('a 403 passes on the Discord error code', async () => {
  const f = fakeFetch(new Response('{"code":50013,"message":"Missing Permissions"}', { status: 403 }));
  const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
  const orig = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await client.addReaction('1', '2', 'x'), { ok: false, status: 403, code: 50013 });
  } finally {
    console.error = orig;
  }
});

test('a 403 with an empty, codeless or non-JSON body has no code and does not throw', async () => {
  const orig = console.error;
  console.error = () => {};
  try {
    for (const text of ['{}', '', 'Forbidden', '{"code":"x"}']) {
      const f = fakeFetch(new Response(text, { status: 403 }));
      const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl: f.impl });
      assert.deepEqual(await client.addReaction('1', '2', 'x'), { ok: false, status: 403 });
    }
  } finally {
    console.error = orig;
  }
});

test('recorder keeps calls as method and args', async () => {
  const r = createRecorder();
  const res = await r.postMessage('1', 'hello');
  assert.deepEqual(res, { ok: true, data: {} });
  await r.addReaction('1', '2', 'x');
  assert.deepEqual(r.calls, [
    { method: 'postMessage', args: ['1', 'hello'] },
    { method: 'addReaction', args: ['1', '2', 'x'] },
  ]);
  r.clear();
  assert.equal(r.calls.length, 0);
});

// Runs before any other test reaches the missing-token path: the error is logged once per isolate.
test('outside dev mode a missing token is reported once and no call is kept', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const kept = devRecorder.calls.length;
  const client = getDiscord({ DISCORD_TOKEN: '' });
  assert.notEqual(client, devRecorder);
  assert.deepEqual(await client.postMessage('1', 'x'), { ok: false, status: 0 });
  assert.deepEqual(await client.addReaction('1', '2', 'x'), { ok: false, status: 0 });
  await getDiscord({}).editOriginal('tok', { content: 'x' });
  await getDiscord({ DEV_MODE: '0' }).followUp('tok', { content: 'x' });
  assert.equal(devRecorder.calls.length, kept);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(errors.mock.calls[0].arguments.join(' '), /DISCORD_TOKEN is missing/);
});

test('getDiscord returns the dev recorder in dev mode without a token', () => {
  assert.equal(getDiscord({ DISCORD_TOKEN: '', DEV_MODE: '1' }), devRecorder);
  assert.equal(getDiscord({ DEV_MODE: '1' }), devRecorder);
  assert.notEqual(getDiscord({ DISCORD_TOKEN: 't', DISCORD_APP_ID: 'a' }), devRecorder);
  assert.notEqual(getDiscord({ DISCORD_TOKEN: 't', DISCORD_APP_ID: 'a', DEV_MODE: '1' }), devRecorder);
});

test('webhook failures never log the interaction token', async () => {
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const failing = createDiscordClient({
      token: 't',
      appId: 'app',
      fetchImpl: async () => new Response('{}', { status: 500 }),
    });
    await failing.editOriginal('SECRET-INTERACTION-TOKEN', { content: 'x' });
    const throwing = createDiscordClient({
      token: 't',
      appId: 'app',
      fetchImpl: async () => {
        throw new Error('boom');
      },
    });
    const result = await throwing.followUp('SECRET-INTERACTION-TOKEN', { content: 'x' });
    assert.deepEqual(result, { ok: false, status: 0 });
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 2);
  for (const line of logged) assert.ok(!line.includes('SECRET-INTERACTION-TOKEN'));
  assert.match(logged[0], /\/webhooks\/app\/:token\/messages\/@original/);
  assert.match(logged[1], /\/webhooks\/app\/:token/);
});

test('thread member failures never log the user ID', async (t) => {
  const userId = '123456789012345678';
  const errors = t.mock.method(console, 'error', () => {});
  const answers = [
    async () => new Response('{}', { status: 404 }),
    async () => {
      throw new Error(`no route to ${userId}`);
    },
  ];
  for (const fetchImpl of answers) {
    const client = createDiscordClient({ token: 't', appId: 'app', fetchImpl });
    assert.equal((await client.getThreadMember('c1', userId)).ok, false);
  }
  const logged = errors.mock.calls.map((call) => call.arguments.join(' '));
  assert.deepEqual(logged, [
    'discord GET /channels/c1/thread-members/:user failed with status 404',
    'discord GET /channels/c1/thread-members/:user network error',
  ]);
});
