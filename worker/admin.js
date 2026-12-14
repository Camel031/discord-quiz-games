import { requireAccess } from './access.js';
import { blockGuild, blockUser, listBlocklist, unblockGuild, unblockUser } from './blocklist.js';
import { isOrphan } from './interactions.js';
import { ADMIN_HISTORY_PAGE_SIZE, ADMIN_REASON_MAX_CHARS } from './limits.js';
import { closeRoom, countRoomsSince, findOpenRoom, listAllOpenRooms, listRoomHistory, roomName } from './registry.js';

/**
 * The owner's admin page under /admin: the page itself (games/admin) and its JSON API under
 * /admin/api/. Every request needs the owner's Cloudflare Access token (access.js). Without one the
 * answer is the same 404 as any page that does not exist, so nothing tells that /admin is there.
 * Discord IDs appear only in these answers, never in a log line, and requests carry them in the
 * JSON body, never in the URL (request URLs show up in wrangler tail).
 */

const API_PREFIX = '/admin/api/';
const ID_RE = /^\d{17,20}$/;
const CODE_RE = /^[a-z0-9]{10}$/;
// A history page position, "<createdAt>.<code>"; the page passes it back without reading it.
const CURSOR_RE = /^(\d{1,16})\.(.+)$/;
// Taiwan keeps UTC+8 all year, so its day starts at 16:00 UTC the day before.
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Never a file of games/: a refused request gets the static assets' 404 for this path.
const MISSING_PAGE = '/__missing__';

/** /admin and every path under it; handleAdmin answers these. */
export const isAdminPath = (pathname) => pathname === '/admin' || pathname.startsWith('/admin/');

/**
 * True for another spelling that the static assets resolve to the admin files: their asset worker
 * percent-decodes each segment, merges repeated slashes and serves /x/ for /x.html, so
 * "/%61dmin/", "//admin/", "/admin%2Findex.html" and "/admin.html" all reach games/admin. It
 * answers those with a redirect to /admin/, which tells that the page exists, so wrangler.jsonc
 * routes them to the Worker first ("/admin.html", "/*%*", "//*") and they get the plain 404.
 */
export function isAdminSpelling(pathname) {
  const decoded = pathname
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment; // a malformed escape stays as it is, as the asset worker leaves it
      }
    })
    .join('/')
    .replace(/\/+/g, '/');
  return isAdminPath(decoded) || decoded === '/admin.html';
}

/** The answer to a request the owner did not make: the same 404 as a page that does not exist. */
export function missingPage(request, env) {
  return env.ASSETS.fetch(new Request(new URL(MISSING_PAGE, request.url), { method: request.method }));
}

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const invalid = () => json({ error: 'invalid input' }, 400);

function noStore(response) {
  const out = new Response(response.body, response);
  out.headers.set('Cache-Control', 'no-store');
  return out;
}

/** A change went through: one log line naming it, without any ID. */
function changed(action) {
  console.log(JSON.stringify({ admin: action }));
  return json({ ok: true });
}

async function readBody(request) {
  try {
    const body = await request.json();
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

const isId = (value) => typeof value === 'string' && ID_RE.test(value);
const isReason = (value) => typeof value === 'string' && [...value].length <= ADMIN_REASON_MAX_CHARS;
const roomStub = (env, room) => env.ROOM.getByName(roomName(room.guildId, room.channelId));

/** The start of the Taipei day that now falls in. */
const taipeiDayStart = (now) => Math.floor((now + TAIPEI_OFFSET_MS) / DAY_MS) * DAY_MS - TAIPEI_OFFSET_MS;

async function listRooms({ env }) {
  const open = await listAllOpenRooms(env.DB);
  const infos = await Promise.allSettled(open.map((room) => roomStub(env, room).info()));
  const rooms = open.map(({ code, guildId, channelId, createdAt: openedAt }, i) => {
    const info = infos[i];
    if (info.status === 'fulfilled') {
      return { code, guildId, channelId, game: info.value.current, viewers: info.value.viewers, openedAt };
    }
    console.error('[admin] reading a room failed', info.reason?.message ?? info.reason);
    return { code, guildId, channelId, game: null, viewers: null, openedAt, error: true };
  });
  return json({ rooms });
}

async function endRoom({ env, match }) {
  const code = match[1];
  const room = CODE_RE.test(code) ? await findOpenRoom(env.DB, code) : null;
  if (room === null) return json({ error: 'not open' }, 404);
  const stub = roomStub(env, room);
  // A D1 row with no room behind it is only closed, as /end does.
  if (await isOrphan(stub, room)) {
    await closeRoom(env.DB, room.code, Date.now());
    return changed('end-room');
  }
  try {
    await stub.end('admin');
  } catch (err) {
    // An open room whose end failed halfway finishes it with its own alarm (pre-flight P10). A row
    // younger than ORPHAN_GRACE_MS whose room is not open yet also lands here and is left alone.
    console.error('[admin] ending a room failed', err?.message ?? err);
    return json({ error: 'end failed' }, 500);
  }
  return changed('end-room');
}

async function addGuild({ request, env }) {
  const body = await readBody(request);
  const { guildId, noStart, reason = '' } = body ?? {};
  if (body === null || !isId(guildId) || typeof noStart !== 'boolean' || !isReason(reason)) return invalid();
  await blockGuild(env.DB, guildId, { noStart, reason }, Date.now());
  return changed('block-guild');
}

async function removeGuild({ request, env }) {
  const { guildId } = (await readBody(request)) ?? {};
  if (!isId(guildId)) return invalid();
  await unblockGuild(env.DB, guildId);
  return changed('unblock-guild');
}

async function addUser({ request, env }) {
  const body = await readBody(request);
  const { userId, reason = '' } = body ?? {};
  if (body === null || !isId(userId) || !isReason(reason)) return invalid();
  await blockUser(env.DB, userId, reason, Date.now());
  return changed('block-user');
}

async function removeUser({ request, env }) {
  const { userId } = (await readBody(request)) ?? {};
  if (!isId(userId)) return invalid();
  await unblockUser(env.DB, userId);
  return changed('unblock-user');
}

function parseCursor(text) {
  const match = CURSOR_RE.exec(text);
  const createdAt = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(createdAt) ? { createdAt, code: match[2] } : null;
}

async function history({ env, url }) {
  const raw = url.searchParams.get('before');
  const before = raw === null ? null : parseCursor(raw);
  if (raw !== null && before === null) return invalid();
  const { rooms, next } = await listRoomHistory(env.DB, { before, limit: ADMIN_HISTORY_PAGE_SIZE });
  return json({ rooms, next: next === null ? null : `${next.createdAt}.${next.code}` });
}

async function usage({ env }) {
  const now = Date.now();
  const [roomsToday, open] = await Promise.all([countRoomsSince(env.DB, taipeiDayStart(now)), listAllOpenRooms(env.DB)]);
  const shards = Array.from({ length: Number(env.GATEWAY_SHARDS) || 0 }, (_, shard) => shard);
  const statuses = await Promise.allSettled(shards.map((shard) => env.GATEWAY.getByName(`gateway:${shard}`).status()));
  const gateway = statuses.map((result, shard) => {
    if (result.status === 'rejected') {
      console.error('[admin] reading a Gateway shard failed', result.reason?.message ?? result.reason);
      return { shard, error: true };
    }
    const { connected, channels, identifiesToday, stopped } = result.value;
    return { shard, connected, channels, identifiesToday, stopped };
  });
  return json({ roomsToday, openRooms: open.length, gateway });
}

// name is what a failure log says, rather than the path.
const ROUTES = [
  { method: 'GET', path: /^rooms$/, name: 'rooms', run: listRooms },
  { method: 'POST', path: /^rooms\/([^/]+)\/end$/, name: 'end-room', run: endRoom },
  { method: 'GET', path: /^blocklist$/, name: 'blocklist', run: async ({ env }) => json(await listBlocklist(env.DB)) },
  { method: 'POST', path: /^blocklist\/guilds$/, name: 'block-guild', run: addGuild },
  { method: 'POST', path: /^blocklist\/guilds\/remove$/, name: 'unblock-guild', run: removeGuild },
  { method: 'POST', path: /^blocklist\/users$/, name: 'block-user', run: addUser },
  { method: 'POST', path: /^blocklist\/users\/remove$/, name: 'unblock-user', run: removeUser },
  { method: 'GET', path: /^history$/, name: 'history', run: history },
  { method: 'GET', path: /^usage$/, name: 'usage', run: usage },
];

const isJsonBody = (request) =>
  (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';

async function api(request, env, url) {
  const { method } = request;
  // Changes (all POST) come only from the page itself: another site's form or script cannot make them.
  if (method === 'POST' && (request.headers.get('Origin') !== url.origin || !isJsonBody(request))) {
    return json({ error: 'forbidden' }, 403);
  }
  const path = url.pathname.slice(API_PREFIX.length);
  for (const route of ROUTES) {
    const match = route.method === method ? route.path.exec(path) : null;
    if (match === null) continue;
    try {
      return await route.run({ request, env, url, match });
    } catch (err) {
      console.error(`[admin] ${route.name} failed`, err?.message ?? err);
      return json({ error: 'server error' }, 500);
    }
  }
  return json({ error: 'not found' }, 404);
}

async function page(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
  }
  // The page is /admin/: its links to admin.js and admin.css need the slash (pre-flight F8).
  if (url.pathname === '/admin') {
    return new Response(null, { status: 302, headers: { Location: new URL('/admin/', url).href, 'Cache-Control': 'no-store' } });
  }
  // As a directory, /admin/ gives games/admin/index.html.
  return noStore(await env.ASSETS.fetch(new Request(new URL(url.pathname, url), { method: request.method })));
}

/** Answer a request for /admin or a path under it (index.js sends every such request here). */
export async function handleAdmin(request, env) {
  if ((await requireAccess(request, env, Date.now())) === null) return missingPage(request, env);
  const url = new URL(request.url);
  return url.pathname.startsWith(API_PREFIX) ? api(request, env, url) : page(request, env, url);
}
