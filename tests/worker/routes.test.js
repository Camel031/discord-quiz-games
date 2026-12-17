import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../../worker/index.js';
import { clientKey } from '../../worker/clientkey.js';
import { devRecorder } from '../../worker/discord.js';
import { roomName } from '../../worker/registry.js';
import { applySchema } from './helpers.js';

const ORIGIN = 'https://quiz.example';
const CODE = /^[a-z0-9]{10}$/;

beforeAll(() => applySchema(env.DB));
beforeEach(() => devRecorder.clear());

/** Call the worker the way the runtime does, with a collectable ExecutionContext. */
async function call(path, { method = 'GET', headers = {}, body, vars = {} } = {}) {
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {} };
  const init = { method, headers };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json', ...headers };
  }
  const res = await worker.fetch(new Request(ORIGIN + path, init), { ...env, ...vars }, ctx);
  await Promise.all(pending);
  return res;
}

const devRoom = async (body = {}) => (await call('/dev/rooms', { method: 'POST', body })).json();
const devMessage = async (code, body) =>
  (await call(`/dev/rooms/${code}/messages`, { method: 'POST', body })).json();

describe('worker routes', () => {
  it('room pages need an open room', async () => {
    const { code } = await devRoom();
    const res = await call(`/r/${code}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('/shell/shell.js');
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const missing = await call('/r/zzzzzzzzzz');
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('找不到這個房間');
    expect((await call('/r/not-a-code')).status).toBe(404);
  });

  it('websocket upgrades check the origin', async () => {
    const { code } = await devRoom();
    expect((await call(`/ws/${code}`)).status).toBe(426);
    const upgrade = { Upgrade: 'websocket' };
    expect((await call(`/ws/${code}`, { headers: { ...upgrade, Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call(`/ws/not-a-code`, { headers: { ...upgrade, Origin: ORIGIN } })).status).toBe(404);

    const res = await call(`/ws/${code}`, { headers: { ...upgrade, Origin: ORIGIN } });
    expect(res.status).toBe(101);
    const ws = res.webSocket;
    const snapshot = new Promise((resolve) => {
      ws.addEventListener('message', (event) => resolve(JSON.parse(event.data)));
    });
    ws.accept();
    ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
    expect((await snapshot).type).toBe('snapshot');
    ws.close(1000, 'done');
  });

  it('the worker passes the client key', async () => {
    const { code } = await devRoom({ guildId: 'g-client', channelId: 'c-client' });
    const stub = env.ROOM.getByName(roomName('g-client', 'c-client'));
    const upgrade = async (headers) => {
      const res = await call(`/ws/${code}`, { headers: { Upgrade: 'websocket', Origin: ORIGIN, ...headers } });
      expect(res.status).toBe(101);
      res.webSocket.accept();
    };
    const address = { 'CF-Connecting-IP': '203.0.113.9' };
    const key = await clientKey(new Request(ORIGIN, { headers: address }));
    expect(key).toMatch(/^[0-9a-f]{16}$/);

    await upgrade(address);
    expect(await stub.connectionCounts()).toEqual({ [key]: 1 });
    // A browser cannot choose its key, with or without an address to count it under.
    await upgrade({ ...address, 'X-Quiz-Client': 'f'.repeat(16) });
    expect(await stub.connectionCounts()).toEqual({ [key]: 2 });
    await upgrade({ 'X-Quiz-Client': 'f'.repeat(16) });
    expect(await stub.connectionCounts()).toEqual({ [key]: 2, '': 1 });
    await stub.end('host');
  });

  it('a socket to a room that is gone is closed with 4004, so the page stops retrying', async () => {
    const { code } = await devRoom({ guildId: 'g-ws-gone', channelId: 'c-ws-gone' });
    await env.ROOM.getByName(roomName('g-ws-gone', 'c-ws-gone')).end('host');
    for (const gone of [code, 'zzzzzzzzzz']) {
      const res = await call(`/ws/${gone}`, { headers: { Upgrade: 'websocket', Origin: ORIGIN } });
      expect(res.status).toBe(101);
      const ws = res.webSocket;
      const closed = new Promise((resolve) => {
        ws.addEventListener('close', (event) => resolve({ code: event.code, reason: event.reason }));
      });
      ws.accept();
      expect(await closed).toEqual({ code: 4004, reason: 'room is not open' });
    }
  });

  it('festival images need an unlocked item', async () => {
    const { code } = await devRoom({ guildId: 'g-img', channelId: 'c-img' });
    const stub = env.ROOM.getByName(roomName('g-img', 'c-img'));
    const r = stub.id.toString();
    const path = (id) => `/festivals/img/${id}.webp?room=${code}&r=${r}`;
    expect((await call(path('FE-A-002'))).status).toBe(404);

    // The host switches to festivals, then someone names the band.
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await call(path('FE-A-002'))).status).toBe(404);
    const result = await devMessage(code, { name: 'Alice', content: '春天吶喊' });
    expect(result.statuses).toEqual(['correct']);

    // The page gets the URL from the snapshot.
    const snapshot = await stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket' } });
    const ws = snapshot.webSocket;
    const first = new Promise((resolve) => ws.addEventListener('message', (e) => resolve(JSON.parse(e.data))));
    ws.accept();
    ws.send(JSON.stringify({ type: 'hello', role: 'viewer' }));
    const image = (await first).games.festivals.found[0].item.image;
    ws.close(1000, 'done');
    expect(image).toBe(`img/FE-A-002.webp?room=${code}&r=${r}`);

    const res = await call(`/festivals/${image}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/webp');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=3600');

    expect((await call('/festivals/img/FE-A-002.webp')).status).toBe(404);
    expect((await call(`/festivals/img/FE-A-002.webp?room=${code}`)).status).toBe(404);
    expect((await call(path('FE-A-003'))).status).toBe(404);
    expect((await call(path('bad%2Fid'))).status).toBe(404);
    expect((await call(`/festivals/img/FE-A-002.webp?room=zzzzzzzzzz&r=${r}`)).status).toBe(404);

    await stub.end('host');
  });

  it('festival images do not touch D1', async () => {
    const { code } = await devRoom({ guildId: 'g-img-d1', channelId: 'c-img-d1' });
    const stub = env.ROOM.getByName(roomName('g-img-d1', 'c-img-d1'));
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await devMessage(code, { name: 'Alice', content: '春天吶喊' })).statuses).toEqual(['correct']);

    const broken = new Proxy({}, { get: () => () => { throw new Error('D1 was used'); } });
    const ctx = { waitUntil() {}, passThroughOnException() {} };
    const url = `${ORIGIN}/festivals/img/FE-A-002.webp?room=${code}&r=${stub.id.toString()}`;
    const res = await worker.fetch(new Request(url), { ...env, DB: broken }, ctx);
    expect(res.status).toBe(200);
    await stub.end('host');
  });

  it('a forged room object id gets 404', async () => {
    const { code } = await devRoom({ guildId: 'g-img-forged', channelId: 'c-img-forged' });
    const stub = env.ROOM.getByName(roomName('g-img-forged', 'c-img-forged'));
    await stub.hostCommand({ action: 'switch', game: 'festivals' });
    expect((await devMessage(code, { name: 'Alice', content: '春天吶喊' })).statuses).toEqual(['correct']);
    const other = env.ROOM.getByName(roomName('g-img-other', 'c-img-other')).id.toString();

    const forged = ['0'.repeat(64), 'zz', 'A'.repeat(64), '', `${stub.id.toString()}0`, other];
    for (const r of forged) {
      const res = await call(`/festivals/img/FE-A-002.webp?room=${code}&r=${r}`);
      expect(res.status, `r=${r}`).toBe(404);
    }
    await stub.end('host');
  });

  it('dev routes exist only in dev mode', async () => {
    expect((await call('/dev/rooms', { method: 'POST', body: {}, vars: { DEV_MODE: '' } })).status).toBe(404);
    const res = await call('/dev/rooms', { method: 'POST', body: {}, vars: { DEV_MODE: '1' } });
    expect(res.status).toBe(200);
    const { code, viewerUrl, hostUrl } = await res.json();
    expect(code).toMatch(CODE);
    expect(viewerUrl).toBe(`${ORIGIN}/r/${code}`);
    expect(hostUrl).toMatch(new RegExp(`^${viewerUrl}#host=[A-Za-z0-9_-]{43}$`));

    expect((await call('/dev/rooms')).status).toBe(404);
    expect((await call('/dev/other', { method: 'POST', body: {} })).status).toBe(404);
    expect((await call(`/dev/rooms/${code}/messages`, { method: 'POST', body: { content: 'x' }, vars: { DEV_MODE: '' } })).status).toBe(404);
  });

  it('dev routes switch off while a Discord token is set, even in dev mode', async () => {
    const { code } = await devRoom({ guildId: 'g-dev-token', channelId: 'c-dev-token' });
    // Not a real token: with one set, the routes must answer 404 before doing anything.
    const vars = { DEV_MODE: '1', DISCORD_TOKEN: 'not-a-real-token' };
    expect((await call('/dev/rooms', { method: 'POST', body: {}, vars })).status).toBe(404);
    expect((await call(`/dev/rooms/${code}/messages`, { method: 'POST', body: { content: 'x' }, vars })).status).toBe(404);
    expect((await call(`/dev/rooms/${code}/discord`, { vars })).status).toBe(404);
  });

  it('a dev room whose open fails frees the channel and answers 500', async () => {
    const guildId = 'g-dev-fail';
    const channelId = 'c-dev-fail';
    // A room already open on the Durable Object makes the open call inside POST /dev/rooms throw.
    await env.ROOM.getByName(roomName(guildId, channelId)).open({
      code: 'yyyyyyyyyy', guildId, channelId, hostUserId: 'x', game: 'universities', now: Date.now(),
    });
    const res = await call('/dev/rooms', { method: 'POST', body: { guildId, channelId } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'the room could not be opened' });
    const { results } = await env.DB.prepare('SELECT ended_at FROM rooms WHERE guild_id = ?').bind(guildId).all();
    expect(results).toHaveLength(1);
    expect(results[0].ended_at).not.toBeNull();
  });

  it('dev messages reach the room', async () => {
    const { code } = await devRoom({ guildId: 'g-dev-msg', channelId: 'c-dev-msg' });
    const result = await devMessage(code, { authorId: 'u1', name: 'Alice', content: '政大', messageId: 'm1' });
    expect(result).toEqual({ statuses: ['correct'], ignored: null });

    const log = await (await call(`/dev/rooms/${code}/discord`)).json();
    expect(log.filter((entry) => entry.method === 'addReaction')).toHaveLength(1);
    expect((await call('/dev/rooms/zzzzzzzzzz/discord')).status).toBe(404);
  });
});
