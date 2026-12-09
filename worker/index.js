export { RoomDO } from './room.js';
export { GatewayDO } from './gateway.js';

// Keep in step with run_worker_first in wrangler.jsonc.
const WORKER_FIRST = [/^\/r\//, /^\/ws\//, /^\/interactions$/, /^\/dev\//, /^\/festivals\/img\//];

// Same framing policy as webserver.py; games/_headers covers direct Static Assets hits.
function withFrameHeaders(response) {
  const out = new Response(response.body, response);
  out.headers.set('X-Frame-Options', 'SAMEORIGIN');
  out.headers.set('Content-Security-Policy', "frame-ancestors 'self'");
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (WORKER_FIRST.some((re) => re.test(pathname))) {
      return withFrameHeaders(new Response('Not found', { status: 404 }));
    }
    return withFrameHeaders(await env.ASSETS.fetch(request));
  },
};