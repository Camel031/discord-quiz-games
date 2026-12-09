// Discord REST client. Every Discord call in the worker goes through here.
// Web-standard APIs only (fetch); never log a token.

export const API_BASE = 'https://discord.com/api/v10';
export const USER_AGENT = 'DiscordBot (https://github.com/Camel031/discord-quiz-games, 0.2.0)';

const NO_MENTIONS = { parse: [] };

// Webhook routes carry the interaction token in the path; keep it out of logs.
function redactPath(path) {
  return path.replace(/^(\/webhooks\/[^/]+)\/[^/]+/, '$1/:token');
}

export function createDiscordClient({ token, appId, fetchImpl = fetch }) {
  async function request(method, path, body) {
    const headers = { Authorization: `Bot ${token}`, 'User-Agent': USER_AGENT };
    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(`${API_BASE}${path}`, init);
    } catch {
      console.error(`discord ${method} ${redactPath(path)} network error`);
      return { ok: false, status: 0 };
    }
    if (res.ok) {
      let data = {};
      try {
        const text = await res.text();
        if (text) data = JSON.parse(text);
      } catch {
        data = {};
      }
      return { ok: true, data };
    }
    const result = { ok: false, status: res.status };
    if (res.status === 429) {
      const limited = [...res.headers.keys()].some((k) => k.toLowerCase().startsWith('x-ratelimit-'));
      if (limited) {
        const seconds = Number(res.headers.get('Retry-After'));
        result.retryAfterMs = Number.isFinite(seconds) ? Math.round(seconds * 1000) : 1000;
      } else {
        result.blocked = true;
      }
    }
    if (res.status === 403) {
      // Discord's JSON error code tells "the bot may not act here" from "this one author blocked the bot".
      try {
        const code = JSON.parse(await res.text())?.code;
        if (typeof code === 'number') result.code = code;
      } catch {
        // an empty or non-JSON body gives no code
      }
    }
    console.error(`discord ${method} ${redactPath(path)} failed with status ${res.status}`);
    return result;
  }

  const withMentions = (body) => ({ ...body, allowed_mentions: NO_MENTIONS });

  return {
    addReaction: (channelId, messageId, emoji) =>
      request('PUT', `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`),
    postMessage: (channelId, content) =>
      request('POST', `/channels/${channelId}/messages`, withMentions({ content })),
    editOriginal: (interactionToken, body) =>
      request('PATCH', `/webhooks/${appId}/${interactionToken}/messages/@original`, withMentions(body)),
    followUp: (interactionToken, body) =>
      request('POST', `/webhooks/${appId}/${interactionToken}`, withMentions(body)),
    getGatewayBot: () => request('GET', '/gateway/bot'),
  };
}

const METHODS = ['addReaction', 'postMessage', 'editOriginal', 'followUp', 'getGatewayBot'];

export function createRecorder() {
  const recorder = {
    calls: [],
    clear() {
      recorder.calls.length = 0;
    },
  };
  for (const method of METHODS) {
    recorder[method] = async (...args) => {
      recorder.calls.push({ method, args });
      return { ok: true, data: {} };
    };
  }
  return recorder;
}

export const devRecorder = createRecorder();

// Outside dev mode without a token nothing can be sent: every call fails at once and nothing is kept.
const missingTokenClient = Object.fromEntries(METHODS.map((method) => [method, async () => ({ ok: false, status: 0 })]));
let reportedMissingToken = false; // once per isolate

export function getDiscord(env) {
  if (typeof env?.DISCORD_TOKEN === 'string' && env.DISCORD_TOKEN !== '') {
    return createDiscordClient({ token: env.DISCORD_TOKEN, appId: env.DISCORD_APP_ID });
  }
  if (env?.DEV_MODE === '1') return devRecorder;
  if (!reportedMissingToken) {
    reportedMissingToken = true;
    console.error('[discord] DISCORD_TOKEN is missing, so no Discord call is sent; set it with wrangler secret put');
  }
  return missingTokenClient;
}
