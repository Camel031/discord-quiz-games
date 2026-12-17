import { env, exports } from 'cloudflare:workers';
import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index.js';
import { devRecorder } from '../../worker/discord.js';
import { ADMIN_REASON_MAX_CHARS, ORPHAN_GRACE_MS } from '../../worker/limits.js';
import { roomName } from '../../worker/registry.js';
import { EMAIL, certFetches, claims, generateKey, publicJwk, serveCerts, signJwt } from './accesstoken.js';
import { applySchema } from './helpers.js';
import { ORIGIN, command, interact, setupInteractions } from './interact.js';

// The page as it is on disk (an empty object while the file does not exist yet).
const pageFiles = import.meta.glob('../../games/admin/index.html', { query: '?raw', import: 'default', eager: true });
const adminPage = Object.values(pageFiles)[0];

// The static asset router matches run_worker_first globs against the raw path: "*" is any run of
// characters and everything else is literal (generateGlobOnlyRuleRegExp in workers-shared).
const wranglerFiles = import.meta.glob('../../wrangler.jsonc', { query: '?raw', import: 'default', eager: true });
const runWorkerFirst = JSON.parse(Object.values(wranglerFiles)[0].replace(/^\s*\/\/.*$/gm, '')).assets.run_worker_first;
const escapeRegex = (text) => text.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
const workerFirst = (path) => runWorkerFirst.some((glob) => new RegExp(`^${glob.split('*').map(escapeRegex).join('.*')}$`).test(path));

// Paths the static assets resolve to games/admin: they percent-decode each segment, merge repeated
// slashes and serve /x/ for /x.html. Their manifest is case-sensitive, so /Admin/ is simply missing.
const ADMIN_SPELLINGS = [
  '/admin', '/admin/', '/admin/index.html', '/admin/admin.js', '/admin//admin.js', '/admin/api/rooms',
  '/admin.html', '//admin/', '//admin/admin.js', '/%61dmin/', '/%61dmin/admin.js', '/a%64min/index.html',
  '/admin%2Fadmin.js', '/%2Fadmin/admin.js', '/%61dmin.html', '/%61dmin/api/rooms',
];

// Discord snowflakes: the admin API takes 17 to 20 digits (pre-flight P18).
const snowflake = (n) => (100000000000000000n + BigInt(n)).toString();
const JSON_ORIGIN = { Origin: ORIGIN, 'Content-Type': 'application/json' };
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let key;
let otherKey;
let certs;
let token;
let certsSpy;

beforeAll(async () => {
  await applySchema(env.DB);
  await setupInteractions();
  key = await generateKey();
  otherKey = await generateKey();
  certs = { keys: [await publicJwk(key)] };
  // Valid for the whole file: half an hour instead of the usual ten minutes.
  const now = Date.now();
  token = await signJwt(claims(now, { exp: Math.floor(now / 1000) + 30 * 60 }), { key });
});
beforeEach(() => {
  devRecorder.clear();
  certsSpy = serveCerts(vi, () => certs);
});
// Each test file has its own D1, so emptying the tables only resets this file's tests: the history
// and usage tests count every row. Tests end the rooms they open before this runs.
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.batch(['rooms', 'blocked_guilds', 'blocked_users'].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

/** Call the Worker as the runtime does and wait for its deferred work. */
async function call(path, { method = 'GET', token: jwt, headers = {}, body, vars = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (jwt) init.headers['Cf-Access-Jwt-Assertion'] = jwt;
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(ORIGIN + path, init), { ...env, ...vars }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

/** A request from the owner's page: a valid token, the same origin and a JSON body type. */
const asOwner = (path, options = {}) => call(path, { token, ...options, headers: { ...JSON_ORIGIN, ...options.headers } });
const ownerJson = async (path, options) => (await asOwner(path, options)).json();

/** Status, headers and body, to compare two responses as a whole. */
async function snapshot(res) {
  return { status: res.status, headers: [...res.headers].sort(), body: await res.text() };
}

const openCode = (guildId, channelId) =>
  env.DB.prepare('SELECT code FROM rooms WHERE guild_id = ? AND channel_id = ? AND ended_at IS NULL')
    .bind(guildId, channelId)
    .first('code');
const endedAt = (code) => env.DB.prepare('SELECT ended_at FROM rooms WHERE code = ?').bind(code).first('ended_at');
const roomStub = (guildId, channelId) => env.ROOM.getByName(roomName(guildId, channelId));

/** Open a room with /start and return its code (null when /start did not open one). */
async function startRoom(guildId, channelId, userId) {
  await interact(command('start', { guildId, channelId, userId }));
  return openCode(guildId, channelId);
}

const lastEdit = () => devRecorder.calls.filter((c) => c.method === 'editOriginal').at(-1)?.args[1].content;

async function insertRoom({ code, guildId, channelId, hostUserId, createdAt, endedAt = null }) {
  await env.DB.prepare('INSERT INTO rooms (code, guild_id, channel_id, host_user_id, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(code, guildId, channelId, hostUserId, createdAt, endedAt)
    .run();
}

describe('admin access', () => {
  it('admin is 404 without a valid token', async () => {
    const [guildId, channelId] = [snowflake(1), snowflake(2)];
    const code = await startRoom(guildId, channelId, snowflake(3));
    expect(code).toMatch(/^[a-z0-9]{10}$/);
    const now = Date.now();
    const tokens = {
      none: undefined,
      aud: await signJwt(claims(now, { aud: ['other-aud'] }), { key }),
      expired: await signJwt(claims(now, { exp: Math.floor(now / 1000) - 1 }), { key }),
      signature: await signJwt(claims(now), { key: otherKey }),
    };
    const requests = [
      ['GET', '/admin'],
      ['GET', '/admin/'],
      ['GET', '/admin/index.html'],
      ['GET', '/admin/admin.js'],
      ['HEAD', '/admin/'],
      ['GET', '/admin/api/rooms'],
      ['POST', `/admin/api/rooms/${code}/end`],
      ['POST', '/admin/api/blocklist/guilds/remove'],
      ['DELETE', '/admin/api/blocklist'],
      ['PUT', '/admin/api/usage'],
    ];
    for (const [method, path] of requests) {
      const body = method === 'POST' ? '{}' : undefined;
      const expected = await snapshot(await call('/no-such-page', { method, headers: JSON_ORIGIN, body }));
      expect(expected.status).toBe(404);
      for (const [name, jwt] of Object.entries(tokens)) {
        const res = await call(path, { method, token: jwt, headers: JSON_ORIGIN, body });
        expect(await snapshot(res), `${name}: ${method} ${path}`).toEqual(expected);
      }
    }
    expect(await endedAt(code)).toBeNull();
    expect((await roomStub(guildId, channelId).info()).open).toBe(true);
    await roomStub(guildId, channelId).end('test');
  });

  it('admin is 404 when access is not configured', async () => {
    const expected = await snapshot(await call('/no-such-page'));
    const unset = [{ ACCESS_AUD: '' }, { ACCESS_TEAM_DOMAIN: '' }, { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' }];
    for (const vars of unset) {
      for (const path of ['/admin/', '/admin/api/rooms']) {
        expect(await snapshot(await asOwner(path, { vars })), `${JSON.stringify(vars)} ${path}`).toEqual(expected);
      }
    }
    expect(certFetches(certsSpy)).toBe(0);
  });

  it('every spelling that reaches the admin files goes to the Worker first', () => {
    // exports.default below calls the Worker without the static asset routing, so the routing is
    // checked against wrangler.jsonc here.
    for (const path of ADMIN_SPELLINGS) expect(workerFirst(path), path).toBe(true);
    for (const path of ['/universities/public.json', '/shell/', '/about/privacy.html', '/']) {
      expect(workerFirst(path), path).toBe(false);
    }
  });

  it('other spellings of the admin paths never reach its files', async () => {
    const get = async (path) => snapshot(await exports.default.fetch(new Request(`http://example.com${path}`)));
    const expected = await get('/no-such-page');
    expect(expected.status).toBe(404);
    for (const path of [...ADMIN_SPELLINGS, '/Admin/', '/ADMIN/admin.js']) expect(await get(path), path).toEqual(expected);
    // An encoded spelling stays the 404 even for the owner.
    expect(await snapshot(await asOwner('/%61dmin/admin.js')), 'owner').toEqual(await snapshot(await call('/no-such-page')));
  });

  it('the page is served with a valid token', async () => {
    expect(adminPage).toContain('<html lang="zh-Hant">');
    const res = await asOwner('/admin/');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(await res.text()).toBe(adminPage);

    const bare = await asOwner('/admin');
    expect(bare.status).toBe(302);
    expect(new URL(bare.headers.get('Location'), ORIGIN).pathname).toBe('/admin/');
    expect(bare.headers.get('Cache-Control')).toBe('no-store');

    for (const file of ['admin.js', 'adminview.js', 'admin.css']) {
      const asset = await asOwner(`/admin/${file}`);
      expect(asset.status, file).toBe(200);
      expect(asset.headers.get('Cache-Control'), file).toBe('no-store');
      expect(asset.headers.get('X-Frame-Options'), file).toBe('SAMEORIGIN');
    }
    expect((await asOwner('/admin/no-such-file.js')).status).toBe(404);
    expect((await asOwner('/admin/', { method: 'POST', body: '{}' })).status).toBe(405);
  });
});

describe('admin api', () => {
  it('open rooms are listed and can be ended', async () => {
    const [guildId, channelId] = [snowflake(11), snowflake(12)];
    const code = await startRoom(guildId, channelId, snowflake(13));
    const { rooms } = await ownerJson('/admin/api/rooms');
    const room = rooms.find((r) => r.code === code);
    expect(room).toEqual({ code, guildId, channelId, game: 'universities', viewers: 0, openedAt: expect.any(Number) });
    expect(Math.abs(room.openedAt - Date.now())).toBeLessThan(60_000);

    devRecorder.clear();
    const res = await asOwner(`/admin/api/rooms/${code}/end`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true });
    expect(await endedAt(code)).not.toBeNull();
    const posted = devRecorder.calls.filter((c) => c.method === 'postMessage' && c.args[0] === channelId);
    expect(posted.some((c) => c.args[1].startsWith('Room ended. Results:'))).toBe(true);
    await runInDurableObject(roomStub(guildId, channelId), (instance) => {
      expect(instance.meta.endReason).toBe('admin');
    });
    expect((await ownerJson('/admin/api/rooms')).rooms).toEqual([]);

    // Ended, unknown and malformed codes are all "not open".
    for (const target of [code, 'zzzzzzzzzz', 'abc']) {
      const again = await asOwner(`/admin/api/rooms/${target}/end`, { method: 'POST' });
      expect(again.status, target).toBe(404);
      expect(await again.json(), target).toEqual({ error: 'not open' });
    }
  });

  it('a room that cannot be asked is listed with an error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const room = { code: 'erroredroo', guildId: snowflake(21), channelId: snowflake(22), hostUserId: snowflake(23), createdAt: Date.now() };
    await insertRoom(room);
    const failing = { getByName: () => ({ info: () => Promise.reject(new Error('room unavailable')) }) };
    const { rooms } = await ownerJson('/admin/api/rooms', { vars: { ROOM: failing } });
    expect(rooms).toEqual([
      { code: room.code, guildId: room.guildId, channelId: room.channelId, game: null, viewers: null, openedAt: room.createdAt, error: true },
    ]);
    expect(error).toHaveBeenCalled();
  });

  it('an end that fails answers 500 and is logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const createdAt = Date.now() - ORPHAN_GRACE_MS - 60_000;
    const room = { code: 'failingend', guildId: snowflake(31), channelId: snowflake(32), hostUserId: snowflake(33), createdAt };
    await insertRoom(room);
    // An open room (not an orphan) whose end throws.
    const failing = {
      getByName: () => ({
        info: async () => ({ code: room.code, open: true, ending: false }),
        end: () => Promise.reject(new Error('D1 is down')),
      }),
    };
    const res = await asOwner(`/admin/api/rooms/${room.code}/end`, { method: 'POST', vars: { ROOM: failing } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'end failed' });
    expect(error.mock.calls.some((args) => String(args[0]).startsWith('[admin]'))).toBe(true);
    expect(await endedAt(room.code)).toBeNull();
  });

  it('an orphan row past the grace period is closed by end', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // An open D1 row whose Room DO never opened (an open and its cleanup both failed).
    const room = {
      code: 'orphanroom', guildId: snowflake(34), channelId: snowflake(35), hostUserId: snowflake(36),
      createdAt: Date.now() - ORPHAN_GRACE_MS - 60_000,
    };
    await insertRoom(room);
    expect((await roomStub(room.guildId, room.channelId).info()).open).toBe(false);
    const res = await asOwner(`/admin/api/rooms/${room.code}/end`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await endedAt(room.code)).not.toBeNull();
    expect((await ownerJson('/admin/api/rooms')).rooms).toEqual([]);
    expect(log.mock.calls.map((args) => args[0])).toContain(JSON.stringify({ admin: 'end-room' }));
  });

  it('a row inside the grace period is not closed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Young enough to belong to a /start that is still opening its room.
    const room = { code: 'youngroom1', guildId: snowflake(37), channelId: snowflake(38), hostUserId: snowflake(39), createdAt: Date.now() };
    await insertRoom(room);
    const res = await asOwner(`/admin/api/rooms/${room.code}/end`, { method: 'POST' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'end failed' });
    expect(error).toHaveBeenCalled();
    expect(await endedAt(room.code)).toBeNull();
    expect((await ownerJson('/admin/api/rooms')).rooms.map((r) => r.code)).toEqual([room.code]);
  });

  it('changes need the same origin', async () => {
    const [guildId, channelId] = [snowflake(41), snowflake(42)];
    const code = await startRoom(guildId, channelId, snowflake(43));
    const end = `/admin/api/rooms/${code}/end`;
    const json = { 'Content-Type': 'application/json' };
    const [keptGuild, keptUser] = [snowflake(44), snowflake(45)];
    await asOwner('/admin/api/blocklist/guilds', { method: 'POST', body: { guildId: keptGuild, noStart: true, reason: '' } });
    await asOwner('/admin/api/blocklist/users', { method: 'POST', body: { userId: keptUser, reason: '' } });
    const before = await ownerJson('/admin/api/blocklist');
    const addGuild = { guildId, noStart: true, reason: '' };
    // Every request carries a valid token; only Origin and Content-Type differ.
    const refused = [
      { path: end, headers: json },
      { path: end, headers: { ...json, Origin: 'https://evil.example' } },
      { path: end, headers: { ...json, Origin: 'null' } },
      { path: end, headers: { Origin: ORIGIN } },
      { path: end, headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' } },
      { path: '/admin/api/blocklist/guilds', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' }, body: addGuild },
      { path: '/admin/api/blocklist/guilds', headers: json, body: addGuild },
      { path: '/admin/api/blocklist/guilds/remove', headers: json, body: { guildId: keptGuild } },
      { path: '/admin/api/blocklist/guilds/remove', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: { guildId: keptGuild } },
      { path: '/admin/api/blocklist/users/remove', headers: { ...json, Origin: 'https://evil.example' }, body: { userId: keptUser } },
    ];
    for (const { path, headers, body = {} } of refused) {
      const res = await call(path, { method: 'POST', token, headers, body });
      expect(res.status, `POST ${path} ${JSON.stringify(headers)}`).toBe(403);
    }
    expect(await endedAt(code)).toBeNull();
    expect(await ownerJson('/admin/api/blocklist')).toEqual(before);
    expect(before.guilds.map((g) => g.guildId)).toEqual([keptGuild]);
    expect(before.users.map((u) => u.userId)).toEqual([keptUser]);
    // A charset parameter is still JSON.
    const ok = await asOwner(end, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    expect(ok.status).toBe(200);
  });

  it('the blocklist can be edited and is used by start', async () => {
    const guildId = snowflake(51);
    const userId = snowflake(52);
    const host = snowflake(53);
    expect(await ownerJson('/admin/api/blocklist')).toEqual({ guilds: [], users: [] });

    const blocked = await asOwner('/admin/api/blocklist/guilds', { method: 'POST', body: { guildId, noStart: true, reason: '名稱不當' } });
    expect(blocked.status).toBe(200);
    expect(await blocked.json()).toEqual({ ok: true });
    expect((await ownerJson('/admin/api/blocklist')).guilds).toEqual([
      { guildId, noStart: true, reason: '名稱不當', createdAt: expect.any(Number) },
    ]);
    expect(await startRoom(guildId, snowflake(54), host)).toBeNull();
    expect(lastEdit()).toBe('This server cannot open quiz rooms.');

    // Posting the same server again changes its row; noStart false still lists it but lets it start.
    await asOwner('/admin/api/blocklist/guilds', { method: 'POST', body: { guildId, noStart: false, reason: '' } });
    expect((await ownerJson('/admin/api/blocklist')).guilds).toEqual([
      { guildId, noStart: false, reason: '', createdAt: expect.any(Number) },
    ]);
    const allowed = await startRoom(guildId, snowflake(55), host);
    expect(allowed).toMatch(/^[a-z0-9]{10}$/);
    await roomStub(guildId, snowflake(55)).end('test');

    await asOwner('/admin/api/blocklist/guilds', { method: 'POST', body: { guildId, noStart: true, reason: '' } });
    // The ID goes in the body, never in the URL (ruling T11-1); the old URL form is not a route.
    const byUrl = await asOwner(`/admin/api/blocklist/guilds/${guildId}`, { method: 'DELETE' });
    expect(byUrl.status).toBe(404);
    expect((await ownerJson('/admin/api/blocklist')).guilds).toHaveLength(1);
    const unblocked = await asOwner('/admin/api/blocklist/guilds/remove', { method: 'POST', body: { guildId } });
    expect(unblocked.status).toBe(200);
    expect(await unblocked.json()).toEqual({ ok: true });
    const reopened = await startRoom(guildId, snowflake(56), host);
    expect(reopened).toMatch(/^[a-z0-9]{10}$/);
    await roomStub(guildId, snowflake(56)).end('test');

    await asOwner('/admin/api/blocklist/users', { method: 'POST', body: { userId, reason: '洗版' } });
    expect((await ownerJson('/admin/api/blocklist')).users).toEqual([{ userId, reason: '洗版', createdAt: expect.any(Number) }]);
    expect(await startRoom(snowflake(57), snowflake(58), userId)).toBeNull();
    expect(lastEdit()).toBe('You cannot host quiz rooms.');
    expect((await asOwner(`/admin/api/blocklist/users/${userId}`, { method: 'DELETE' })).status).toBe(404);
    expect((await asOwner('/admin/api/blocklist/users/remove', { method: 'POST', body: { userId } })).status).toBe(200);
    expect(await ownerJson('/admin/api/blocklist')).toEqual({ guilds: [], users: [] });

    const longest = '字'.repeat(ADMIN_REASON_MAX_CHARS);
    expect((await asOwner('/admin/api/blocklist/users', { method: 'POST', body: { userId, reason: longest } })).status).toBe(200);
    const invalid = [
      ['POST', '/admin/api/blocklist/guilds', { guildId: 'abc', noStart: true, reason: '' }],
      ['POST', '/admin/api/blocklist/guilds', { guildId: '1234567890123456', noStart: true, reason: '' }],
      ['POST', '/admin/api/blocklist/guilds', { guildId: '123456789012345678901', noStart: true, reason: '' }],
      ['POST', '/admin/api/blocklist/guilds', { guildId: 123456789012345678, noStart: true, reason: '' }],
      ['POST', '/admin/api/blocklist/guilds', { guildId, noStart: 'yes', reason: '' }],
      ['POST', '/admin/api/blocklist/guilds', { guildId, noStart: true, reason: `${longest}字` }],
      ['POST', '/admin/api/blocklist/users', { userId: 'abc', reason: '' }],
      ['POST', '/admin/api/blocklist/users', { userId, reason: 42 }],
      ['POST', '/admin/api/blocklist/users', 'not json'],
      ['POST', '/admin/api/blocklist/users', '[]'],
      ['POST', '/admin/api/blocklist/guilds/remove', { guildId: 'abc' }],
      ['POST', '/admin/api/blocklist/guilds/remove', { userId }],
      ['POST', '/admin/api/blocklist/users/remove', { userId: 'abc' }],
      ['POST', '/admin/api/blocklist/users/remove', 'not json'],
    ];
    for (const [method, path, body] of invalid) {
      const res = await asOwner(path, { method, body });
      expect(res.status, `${method} ${path} ${JSON.stringify(body)}`).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid input' });
    }
    expect(await ownerJson('/admin/api/blocklist')).toEqual({ guilds: [], users: [{ userId, reason: longest, createdAt: expect.any(Number) }] });
  });

  it('history pages through every room', async () => {
    const base = Date.now() - DAY_MS;
    // Three rooms share each millisecond, and the page boundary falls inside such a group.
    const made = Array.from({ length: 60 }, (_, i) => ({
      code: `h${String(i).padStart(9, '0')}`,
      guildId: snowflake(100 + (i % 4)),
      channelId: snowflake(200 + i),
      hostUserId: i === 7 ? '' : snowflake(300 + i),
      createdAt: base + Math.floor(i / 3),
      endedAt: i === 59 ? null : base + 60_000 + i,
    }));
    for (const room of made) await insertRoom(room);
    const newestFirst = [...made].sort((a, b) => b.createdAt - a.createdAt || (a.code < b.code ? 1 : -1));

    const first = await ownerJson('/admin/api/history');
    expect(first.rooms).toHaveLength(50);
    expect(first.next).not.toBeNull();
    expect(first.rooms).toEqual(newestFirst.slice(0, 50));

    const second = await ownerJson(`/admin/api/history?before=${encodeURIComponent(first.next)}`);
    expect(second.rooms).toHaveLength(10);
    expect(second.next).toBeNull();
    expect(second.rooms).toEqual(newestFirst.slice(50));
    expect(second.rooms.find((r) => r.code === 'h000000007').hostUserId).toBe('');

    for (const before of ['abc', '', '12.', `${Number.MAX_SAFE_INTEGER}0.h000000001`]) {
      const res = await asOwner(`/admin/api/history?before=${encodeURIComponent(before)}`);
      expect(res.status, before).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid input' });
    }
  });

  it("usage counts today's rooms in Taipei time and reports the gateway", async () => {
    const now = Date.now();
    const midnight = Math.floor((now + TAIPEI_OFFSET_MS) / DAY_MS) * DAY_MS - TAIPEI_OFFSET_MS;
    await insertRoom({ code: 'yesterday1', guildId: snowflake(61), channelId: snowflake(62), hostUserId: snowflake(63), createdAt: midnight - 60_000, endedAt: midnight });
    await insertRoom({ code: 'todayroom1', guildId: snowflake(61), channelId: snowflake(64), hostUserId: snowflake(63), createdAt: midnight + 60_000 });

    const usage = await ownerJson('/admin/api/usage');
    expect(usage.roomsToday).toBe(1);
    expect(usage.openRooms).toBe(1);
    expect(usage.gateway).toHaveLength(Number(env.GATEWAY_SHARDS));
    expect(usage.gateway[0]).toEqual({
      shard: 0, connected: false, channels: expect.any(Number), identifiesToday: expect.any(Number), stopped: null,
    });

    // stopped passes the Gateway's own value through: a close code or the identify cap.
    const gateway = env.GATEWAY.getByName('gateway:0');
    for (const stopped of [4004, 'identify-cap']) {
      await runInDurableObject(gateway, (instance) => {
        instance.stopped = stopped;
      });
      expect((await ownerJson('/admin/api/usage')).gateway[0].stopped).toBe(stopped);
    }
    await runInDurableObject(gateway, (instance) => {
      instance.stopped = null;
    });

    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = { getByName: () => ({ status: () => Promise.reject(new Error('gateway unavailable')) }) };
    expect((await ownerJson('/admin/api/usage', { vars: { GATEWAY: failing } })).gateway).toEqual([{ shard: 0, error: true }]);
    expect(error).toHaveBeenCalled();
  });

  it('other api paths are 404', async () => {
    const requests = [
      ['GET', '/admin/api/'], ['GET', '/admin/api/nothing'], ['POST', '/admin/api/rooms'], ['GET', '/admin/api/rooms/abcdefghij/end'],
      ['DELETE', '/admin/api/blocklist'], ['DELETE', `/admin/api/blocklist/guilds/${snowflake(81)}`],
      ['DELETE', `/admin/api/blocklist/users/${snowflake(82)}`], ['GET', '/admin/api/blocklist/users/remove'],
    ];
    for (const [method, path] of requests) {
      const res = await asOwner(path, { method, body: method === 'POST' ? '{}' : undefined });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.json()).toEqual({ error: 'not found' });
    }
  });

  it('admin actions are logged by name, without IDs, tokens or emails', async () => {
    const [guildId, channelId, userId] = [snowflake(71), snowflake(72), snowflake(73)];
    const code = await startRoom(guildId, channelId, userId);
    const lines = [];
    for (const level of ['log', 'warn', 'error']) {
      vi.spyOn(console, level).mockImplementation((...args) => lines.push(args.map(String).join(' ')));
    }
    await asOwner('/admin/api/blocklist/guilds', { method: 'POST', body: { guildId, noStart: true, reason: '' } });
    await asOwner('/admin/api/blocklist/guilds/remove', { method: 'POST', body: { guildId } });
    await asOwner('/admin/api/blocklist/users', { method: 'POST', body: { userId, reason: '' } });
    await asOwner('/admin/api/blocklist/users/remove', { method: 'POST', body: { userId } });
    await asOwner(`/admin/api/rooms/${code}/end`, { method: 'POST' });
    await asOwner('/admin/api/history');
    await call('/admin/api/rooms', { token: await signJwt(claims(Date.now(), { aud: ['other-aud'] }), { key }) });

    for (const action of ['block-guild', 'unblock-guild', 'block-user', 'unblock-user', 'end-room']) {
      expect(lines).toContain(JSON.stringify({ admin: action }));
    }
    expect(lines).toContain('[admin] access denied aud');
    const all = lines.join('\n');
    for (const secret of [guildId, channelId, userId, token, EMAIL]) expect(all).not.toContain(secret);
  });
});
