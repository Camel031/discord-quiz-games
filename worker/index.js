import { handleAdmin, isAdminPath, isAdminSpelling, missingPage } from './admin.js';
import { CLIENT_HEADER, clientKey } from './clientkey.js';
import { getDiscord } from './discord.js';
import { handleInteraction } from './interactions.js';
import { cachedLeaderboard } from './leaderboard.js';
import { cachedLobby, lobbyListing } from './lobby.js';
import { purgeExpired } from './privacy.js';
import { closeRoom, findOpenRoom, openRoom, roomName } from './registry.js';

export { RoomDO } from './room.js';
export { GatewayDO } from './gateway.js';
export { ConnectionsDO } from './connections.js';

// Keep in step with run_worker_first in wrangler.jsonc. Its admin entries ("/admin", "/admin/*",
// "/admin.html", "/*%*", "//*") are left out: route() answers the admin paths and their other
// spellings first (admin.js), and any other path with "%" or "//" goes on to the static assets.
const WORKER_FIRST = [/^\/r\//, /^\/ws\//, /^\/interactions$/, /^\/dev\//, /^\/festivals\/img\//, /^\/api\//];

const CODE_RE = /^[a-z0-9]{10}$/;
const OBJECT_ID_RE = /^[0-9a-f]{64}$/;
const ROOM_GONE = 4004; // WebSocket close code: the room ended or does not exist
const ROOM_PAGE = /^\/r\/([^/]+)$/;
const ROOM_SOCKET = /^\/ws\/([^/]+)$/;
const FESTIVAL_IMAGE = /^\/festivals\/img\/([A-Za-z0-9-]+)\.webp$/;
const API_LEADERBOARD = '/api/leaderboard';
const API_LOBBY = '/api/lobby';
const DEV_ROOMS = /^\/dev\/rooms$/;
const DEV_ROOM_MESSAGES = /^\/dev\/rooms\/([^/]+)\/messages$/;
const DEV_ROOM_DISCORD = /^\/dev\/rooms\/([^/]+)\/discord$/;

const NOT_FOUND_PAGE = `<!doctype html>
<html lang="zh-Hant">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>找不到房間</title></head>
<body><p>找不到這個房間，可能已經結束了。</p></body>
</html>
`;

// Same framing policy as webserver.py; games/_headers covers direct Static Assets hits.
function withFrameHeaders(response) {
  const out = new Response(response.body, response);
  out.headers.set('X-Frame-Options', 'SAMEORIGIN');
  out.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
  return out;
}

const notFound = () => new Response('Not found', { status: 404 });
const json = (value, status = 200) => Response.json(value, { status });

async function readJson(request) {
  try {
    const body = await request.json();
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return {};
  }
}

const roomStub = (env, room) => env.ROOM.getByName(roomName(room.guildId, room.channelId));

async function roomPage(request, env, code) {
  if (!CODE_RE.test(code) || !(await findOpenRoom(env.DB, code))) {
    return new Response(NOT_FOUND_PAGE, {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  const shell = await env.ASSETS.fetch(new URL('/shell/', request.url));
  const res = new Response(shell.body, shell);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

// The request for a Room DO, with the client key this Worker computed in place of any the browser sent.
async function withClientKey(request) {
  const headers = new Headers(request.headers);
  const key = await clientKey(request);
  if (key === null) headers.delete(CLIENT_HEADER);
  else headers.set(CLIENT_HEADER, key);
  return new Request(request, { headers });
}

async function roomSocket(request, env, code) {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade', { status: 426 });
  }
  if (request.headers.get('Origin') !== new URL(request.url).origin) {
    return new Response('Forbidden origin', { status: 403 });
  }
  if (!CODE_RE.test(code)) return notFound();
  const room = await findOpenRoom(env.DB, code);
  if (room) return roomStub(env, room).fetch(await withClientKey(request));
  // A page that missed the ended message would only see an HTTP error as close 1006 and keep
  // retrying; close 4004, as the Room DO does, tells it the room is gone for good.
  const pair = new WebSocketPair();
  const [client, server] = [pair[0], pair[1]];
  server.accept();
  server.close(ROOM_GONE, 'room is not open');
  return new Response(null, { status: 101, webSocket: client });
}

async function festivalImage(request, env, id) {
  const url = new URL(request.url);
  const code = url.searchParams.get('room') ?? '';
  const objectId = url.searchParams.get('r') ?? '';
  if (!CODE_RE.test(code) || !OBJECT_ID_RE.test(objectId)) return notFound();
  let stub;
  try {
    stub = env.ROOM.get(env.ROOM.idFromString(objectId));
  } catch {
    return notFound(); // not an ID of this namespace
  }
  if (!(await stub.canShowImage(code, 'festivals', id))) return notFound();
  const image = await env.ASSETS.fetch(new URL(url.pathname, url));
  if (!image.ok) return notFound();
  const res = new Response(image.body, image);
  res.headers.set('Cache-Control', 'private, max-age=3600');
  return res;
}

// Fake Discord input for local development: only with DEV_MODE '1' and no Discord token, so a
// tunnel to a Worker that holds the real bot token never exposes these routes.
const devRoutesOn = (env) => env.DEV_MODE === '1' && !env.DISCORD_TOKEN;

async function devRoutes(request, env) {
  const { pathname, origin } = new URL(request.url);
  const { method } = request;

  if (method === 'POST' && DEV_ROOMS.test(pathname)) {
    const { guildId = 'dev-guild', channelId = crypto.randomUUID(), game = 'universities' } = await readJson(request);
    const now = Date.now();
    const hostUserId = 'dev-host';
    const opened = await openRoom(env.DB, { guildId, channelId, hostUserId, now });
    if (!opened.code) return json(opened, 409);
    const { code } = opened;
    let hostSecret;
    try {
      // Listed in the lobby by the same rules as /start (the local D1's guild_settings and block list).
      const listing = await lobbyListing(env.DB, getDiscord(env), guildId, Date.now());
      ({ hostSecret } = await env.ROOM.getByName(roomName(guildId, channelId)).open({
        code, guildId, channelId, hostUserId, game, now, ...listing,
      }));
    } catch (err) {
      // No room stands behind the D1 row, so free the channel before answering (as /start does).
      console.error(`[dev] opening room ${code} failed: ${err?.message ?? err}`);
      await closeRoom(env.DB, code, Date.now());
      return json({ error: 'the room could not be opened' }, 500);
    }
    const viewerUrl = `${origin}/r/${code}`;
    return json({ code, viewerUrl, hostUrl: `${viewerUrl}#host=${hostSecret}` });
  }

  const messages = method === 'POST' ? pathname.match(DEV_ROOM_MESSAGES) : null;
  const discord = method === 'GET' ? pathname.match(DEV_ROOM_DISCORD) : null;
  const code = (messages ?? discord)?.[1];
  if (code === undefined) return notFound();
  const room = CODE_RE.test(code) ? await findOpenRoom(env.DB, code) : null;
  if (!room) return notFound();

  if (discord) return json(await roomStub(env, room).devDiscordLog());
  const { authorId = 'dev-user', name = 'dev', content, messageId = crypto.randomUUID() } = await readJson(request);
  if (typeof content !== 'string') return json({ error: 'content must be a string' }, 400);
  const { guildId, channelId } = room;
  return json(await roomStub(env, room).chatMessage({ messageId, guildId, channelId, authorId, name, content }));
}

// The public cross-server leaderboard: names and points of the players who chose to be public.
async function leaderboard(env) {
  try {
    const res = Response.json(await cachedLeaderboard(env.DB, Date.now()));
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (err) {
    console.error(`leaderboard failed: ${err?.message ?? err}`);
    return json({ error: 'The leaderboard could not be read.' }, 500);
  }
}

// The public lobby: the listed rooms of servers that turned the lobby on, without any Discord ID.
async function lobby(env) {
  try {
    const res = Response.json(await cachedLobby(env.DB, Date.now()));
    res.headers.set('Cache-Control', 'no-store');
    return res;
  } catch (err) {
    console.error(`lobby failed: ${err?.message ?? err}`);
    return json({ error: 'The lobby could not be read.' }, 500);
  }
}

async function route(request, env, ctx) {
  const { pathname } = new URL(request.url);
  // Before any other route, for every method: nothing of the admin page without the owner's token.
  if (isAdminPath(pathname)) return handleAdmin(request, env);
  if (isAdminSpelling(pathname)) return missingPage(request, env);
  if (request.method === 'GET') {
    const page = pathname.match(ROOM_PAGE);
    if (page) return roomPage(request, env, page[1]);
    const socket = pathname.match(ROOM_SOCKET);
    if (socket) return roomSocket(request, env, socket[1]);
    const image = pathname.match(FESTIVAL_IMAGE);
    if (image) return festivalImage(request, env, image[1]);
  }
  if (pathname === API_LEADERBOARD && request.method === 'GET') return leaderboard(env);
  if (pathname === API_LOBBY && request.method === 'GET') return lobby(env);
  if (pathname === '/interactions') {
    return request.method === 'POST' ? handleInteraction(request, env, ctx) : new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }
  if (/^\/dev\//.test(pathname) && devRoutesOn(env)) return devRoutes(request, env);
  if (WORKER_FIRST.some((re) => re.test(pathname))) return notFound();
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    return withFrameHeaders(await route(request, env, ctx));
  },

  // The daily Cron Trigger (triggers.crons in wrangler.jsonc).
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      purgeExpired(env.DB, Date.now()).catch((err) => console.error(`daily purge failed: ${err?.message ?? err}`)),
    );
  },
};
