import { IDENTIFY_BACKOFF_MS } from './limits.js';
import { roomName } from './registry.js';

// Discord Gateway protocol as pure functions. No Workers-only imports; every function
// returns a new session object and never mutates its argument.

export const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
// GUILDS (1) + GUILD_MESSAGES (512) + MESSAGE_CONTENT (32768)
export const INTENTS = 33281;
export const NO_RECONNECT_CODES = [4004, 4010, 4011, 4012, 4013, 4014];
export const FRESH_IDENTIFY_CODES = [4007, 4009];
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000, 60000];
export const ZOMBIE_CLOSE_CODE = 4900;

export function newSession(saved = null) {
  return {
    sessionId: saved?.sessionId ?? null,
    resumeUrl: saved?.resumeUrl ?? null,
    seq: saved?.seq ?? null,
    heartbeatMs: null,
    nextBeatAt: null,
    awaitingAck: false,
    failures: 0,
    invalidStreak: 0, // non-resumable invalid sessions since the last READY
  };
}

export function connectUrl(session) {
  if (!session.resumeUrl) return GATEWAY_URL;
  const url = new URL(session.resumeUrl);
  url.searchParams.set('v', '10');
  url.searchParams.set('encoding', 'json');
  return url.toString();
}

const cleared = (session) => ({ ...session, sessionId: null, resumeUrl: null, seq: null });

export function handlePayload(session, payload, { now, token, shard, shardCount, random }) {
  const send = (p) => ({ type: 'send', payload: p });
  switch (payload.op) {
    case 10: {
      const heartbeatMs = payload.d.heartbeat_interval;
      const next = { ...session, heartbeatMs, nextBeatAt: now + heartbeatMs * random(), awaitingAck: false };
      const first = session.sessionId
        ? send({ op: 6, d: { token, session_id: session.sessionId, seq: session.seq } })
        : send({
            op: 2,
            d: {
              token,
              intents: INTENTS,
              properties: { os: 'linux', browser: 'discord-quiz-games', device: 'discord-quiz-games' },
              shard: [shard, shardCount],
            },
          });
      return { session: next, actions: [first] };
    }
    case 11:
      return { session: { ...session, awaitingAck: false }, actions: [] };
    case 1:
      return { session, actions: [send({ op: 1, d: session.seq })] };
    case 0: {
      let next = payload.s == null ? { ...session } : { ...session, seq: payload.s };
      const actions = [];
      if (payload.t === 'READY') {
        next = {
          ...next, sessionId: payload.d.session_id, resumeUrl: payload.d.resume_gateway_url, failures: 0, invalidStreak: 0,
        };
        actions.push({ type: 'save' });
        // Every server of this shard; the caller deletes the data of servers that are gone.
        if (Array.isArray(payload.d.guilds)) actions.push({ type: 'guilds', ids: payload.d.guilds.map((g) => g.id) });
      } else if (payload.t === 'RESUMED') {
        next = { ...next, failures: 0 };
      } else if (payload.t === 'MESSAGE_CREATE' || payload.t === 'GUILD_DELETE') {
        actions.push({ type: 'dispatch', event: payload.t, d: payload.d });
      }
      return { session: next, actions };
    }
    case 7:
      return { session, actions: [{ type: 'reconnect', resume: true }] };
    case 9:
      if (payload.d === true) return { session, actions: [{ type: 'reconnect', resume: true }] };
      return {
        session: { ...cleared(session), invalidStreak: session.invalidStreak + 1 },
        actions: [{ type: 'reconnect', resume: false }],
      };
    default:
      return { session, actions: [] };
  }
}

/** Wait before a fresh Identify: 1 to 5 seconds (Discord's advice) plus a backoff for repeated invalid sessions. */
export function identifyDelayMs(session, random) {
  const step = Math.min(Math.max(session.invalidStreak - 1, 0), IDENTIFY_BACKOFF_MS.length - 1);
  return 1000 + random() * 4000 + IDENTIFY_BACKOFF_MS[step];
}

/** The UTC calendar day of a time, as 'YYYY-MM-DD'. */
export function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

/** The next UTC midnight after a time, in milliseconds. */
export function nextUtcDayAt(now) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

/**
 * Count one Identify against a daily cap. counter is { day, count } or null and starts over on
 * a new UTC day. Returns { counter, allowed }; when the cap is reached the counter is unchanged.
 */
export function countIdentify(counter, now, cap) {
  const day = utcDay(now);
  const count = counter?.day === day ? counter.count : 0;
  if (count >= cap) return { counter, allowed: false };
  return { counter: { day, count: count + 1 }, allowed: true };
}

export function heartbeatAction(session, now) {
  if (session.nextBeatAt == null || now < session.nextBeatAt) return { session, actions: [] };
  if (session.awaitingAck) return { session, actions: [{ type: 'reconnect', resume: true }] };
  return {
    session: { ...session, awaitingAck: true, nextBeatAt: now + session.heartbeatMs },
    actions: [{ type: 'send', payload: { op: 1, d: session.seq } }],
  };
}

export function handleClose(session, code) {
  const delayMs = RECONNECT_DELAYS_MS[Math.min(session.failures, RECONNECT_DELAYS_MS.length - 1)];
  const counted = { ...session, failures: session.failures + 1 };
  if (NO_RECONNECT_CODES.includes(code)) return { session: counted, next: 'stop', delayMs };
  if (FRESH_IDENTIFY_CODES.includes(code)) return { session: cleared(counted), next: 'identify', delayMs };
  return { session: counted, next: session.sessionId ? 'resume' : 'identify', delayMs };
}

export function shardOf(guildId, shardCount) {
  return Number((BigInt(guildId) >> 22n) % BigInt(shardCount));
}

export function toChatMessage(d, channels) {
  if (!d.guild_id || d.author?.bot || d.webhook_id) return null;
  if (!channels.has(roomName(d.guild_id, d.channel_id))) return null;
  if (d.content === '') return null;
  return {
    messageId: d.id,
    guildId: d.guild_id,
    channelId: d.channel_id,
    authorId: d.author.id,
    name: d.member?.nick || d.author.global_name || d.author.username,
    content: d.content,
  };
}
