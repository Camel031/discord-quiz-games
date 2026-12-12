import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FRESH_IDENTIFY_CODES,
  GATEWAY_URL,
  INTENTS,
  NO_RECONNECT_CODES,
  RECONNECT_DELAYS_MS,
  ZOMBIE_CLOSE_CODE,
  connectUrl,
  countIdentify,
  handleClose,
  handlePayload,
  heartbeatAction,
  identifyDelayMs,
  newSession,
  nextUtcDayAt,
  shardOf,
  toChatMessage,
  utcDay,
} from '../../worker/gatewaycore.js';
import { roomName } from '../../worker/registry.js';

function deepFreeze(obj) {
  for (const v of Object.values(obj)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(obj);
}

const ctx = { now: 1000, token: 'tok', shard: 0, shardCount: 1, random: () => 0.5 };
const live = (extra = {}) => deepFreeze({ ...newSession(), ...extra });

test('constants', () => {
  assert.equal(GATEWAY_URL, 'wss://gateway.discord.gg/?v=10&encoding=json');
  assert.equal(INTENTS, 1 + 512 + 32768);
  assert.equal(INTENTS, 33281);
  assert.deepEqual(NO_RECONNECT_CODES, [4004, 4010, 4011, 4012, 4013, 4014]);
  assert.deepEqual(FRESH_IDENTIFY_CODES, [4007, 4009]);
  assert.deepEqual(RECONNECT_DELAYS_MS, [1000, 2000, 5000, 10000, 30000, 60000]);
  assert.equal(ZOMBIE_CLOSE_CODE, 4900);
});

test('newSession defaults and saved fields', () => {
  assert.deepEqual(newSession(), {
    sessionId: null, resumeUrl: null, seq: null, heartbeatMs: null, nextBeatAt: null, awaitingAck: false, failures: 0,
    invalidStreak: 0,
  });
  const s = newSession({ sessionId: 'abc', resumeUrl: 'wss://r.discord.gg', seq: 7, failures: 9, heartbeatMs: 5 });
  assert.deepEqual(s, {
    sessionId: 'abc', resumeUrl: 'wss://r.discord.gg', seq: 7, heartbeatMs: null, nextBeatAt: null, awaitingAck: false, failures: 0,
    invalidStreak: 0,
  });
});

test('connectUrl', () => {
  assert.equal(connectUrl(newSession()), GATEWAY_URL);
  assert.equal(connectUrl(newSession({ sessionId: 'a', resumeUrl: 'wss://r.discord.gg', seq: 1 })), 'wss://r.discord.gg/?v=10&encoding=json');
  assert.equal(connectUrl(newSession({ sessionId: 'a', resumeUrl: 'wss://r.discord.gg/', seq: 1 })), 'wss://r.discord.gg/?v=10&encoding=json');
  assert.equal(
    connectUrl(newSession({ sessionId: 'a', resumeUrl: 'wss://r.discord.gg/?v=9&encoding=json', seq: 1 })),
    'wss://r.discord.gg/?v=10&encoding=json',
  );
  const extra = connectUrl(newSession({ sessionId: 'a', resumeUrl: 'wss://r.discord.gg/?x=1', seq: 1 }));
  const p = new URL(extra).searchParams;
  assert.equal(p.get('x'), '1');
  assert.deepEqual(p.getAll('v'), ['10']);
  assert.deepEqual(p.getAll('encoding'), ['json']);
});

test('op 10 Hello without session sends Identify and schedules the first beat with jitter', () => {
  const input = live();
  const { session, actions } = handlePayload(input, { op: 10, d: { heartbeat_interval: 41250 } }, ctx);
  assert.equal(session.heartbeatMs, 41250);
  assert.equal(session.nextBeatAt, 1000 + 41250 * 0.5);
  assert.deepEqual(actions, [{
    type: 'send',
    payload: {
      op: 2,
      d: {
        token: 'tok',
        intents: 33281,
        properties: { os: 'linux', browser: 'discord-quiz-games', device: 'discord-quiz-games' },
        shard: [0, 1],
      },
    },
  }]);
  assert.equal(input.heartbeatMs, null);
});

test('op 10 Hello with a session id sends Resume with the current seq', () => {
  const { actions } = handlePayload(live({ sessionId: 'sess', seq: 42 }), { op: 10, d: { heartbeat_interval: 1000 } }, ctx);
  assert.deepEqual(actions, [{ type: 'send', payload: { op: 6, d: { token: 'tok', session_id: 'sess', seq: 42 } } }]);
});

test('op 10 Hello with a session id and null seq keeps seq null', () => {
  const { actions } = handlePayload(live({ sessionId: 'sess' }), { op: 10, d: { heartbeat_interval: 1000 } }, ctx);
  assert.equal(actions[0].payload.d.seq, null);
});

test('op 11 clears awaitingAck', () => {
  const input = live({ awaitingAck: true });
  const { session, actions } = handlePayload(input, { op: 11 }, ctx);
  assert.equal(session.awaitingAck, false);
  assert.deepEqual(actions, []);
  assert.equal(input.awaitingAck, true);
});

test('op 1 answers with a heartbeat at once', () => {
  const { session, actions } = handlePayload(live({ seq: 5 }), { op: 1 }, ctx);
  assert.deepEqual(actions, [{ type: 'send', payload: { op: 1, d: 5 } }]);
  assert.equal(session.seq, 5);
});

test('op 0 updates seq', () => {
  const input = live({ seq: 1 });
  const { session, actions } = handlePayload(input, { op: 0, s: 2, t: 'GUILD_CREATE', d: {} }, ctx);
  assert.equal(session.seq, 2);
  assert.deepEqual(actions, []);
  assert.equal(input.seq, 1);
});

test('op 0 without s keeps seq', () => {
  const { session } = handlePayload(live({ seq: 3 }), { op: 0, t: 'GUILD_CREATE', d: {} }, ctx);
  assert.equal(session.seq, 3);
});

test('READY records session id and resume url, saves, and resets failures', () => {
  const input = live({ failures: 3 });
  const { session, actions } = handlePayload(
    input,
    { op: 0, s: 1, t: 'READY', d: { session_id: 'S', resume_gateway_url: 'wss://resume.discord.gg' } },
    ctx,
  );
  assert.equal(session.sessionId, 'S');
  assert.equal(session.resumeUrl, 'wss://resume.discord.gg');
  assert.equal(session.seq, 1);
  assert.equal(session.failures, 0);
  assert.deepEqual(actions, [{ type: 'save' }]);
  assert.equal(input.sessionId, null);
});

const readyPayload = (extra = {}) => ({
  op: 0, s: 1, t: 'READY', d: { session_id: 'S', resume_gateway_url: 'wss://resume.discord.gg', ...extra },
});

test('READY lists the guild ids', () => {
  const guilds = [{ id: '1', unavailable: true }, { id: '2', unavailable: true }];
  const { actions } = handlePayload(live(), readyPayload({ guilds }), ctx);
  assert.deepEqual(actions.find((a) => a.type === 'guilds'), { type: 'guilds', ids: ['1', '2'] });
  assert.ok(actions.some((a) => a.type === 'save'));
});

test('READY without guilds has no guilds action', () => {
  const { actions } = handlePayload(live(), readyPayload(), ctx);
  assert.equal(actions.some((a) => a.type === 'guilds'), false);
});

test('GUILD_DELETE is dispatched', () => {
  const d = { id: '1' };
  const { session, actions } = handlePayload(live(), { op: 0, s: 4, t: 'GUILD_DELETE', d }, ctx);
  assert.equal(session.seq, 4);
  assert.deepEqual(actions, [{ type: 'dispatch', event: 'GUILD_DELETE', d }]);
});

test('RESUMED resets failures', () => {
  const input = live({ failures: 4, sessionId: 'S', seq: 9 });
  const { session, actions } = handlePayload(input, { op: 0, s: 10, t: 'RESUMED', d: {} }, ctx);
  assert.equal(session.failures, 0);
  assert.equal(session.seq, 10);
  assert.deepEqual(actions, []);
  assert.equal(input.failures, 4);
});

test('MESSAGE_CREATE is dispatched', () => {
  const d = { id: '1', content: 'hi' };
  const { session, actions } = handlePayload(live(), { op: 0, s: 3, t: 'MESSAGE_CREATE', d }, ctx);
  assert.equal(session.seq, 3);
  assert.deepEqual(actions, [{ type: 'dispatch', event: 'MESSAGE_CREATE', d }]);
});

test('unknown opcode gives no actions', () => {
  const input = live();
  const { session, actions } = handlePayload(input, { op: 99 }, ctx);
  assert.deepEqual(actions, []);
  assert.deepEqual(session, input);
});

test('op 7 reconnects with resume', () => {
  const { actions } = handlePayload(live(), { op: 7 }, ctx);
  assert.deepEqual(actions, [{ type: 'reconnect', resume: true }]);
});

test('op 9 resumable reconnects with resume and keeps the session', () => {
  const { session, actions } = handlePayload(live({ sessionId: 'S', seq: 4 }), { op: 9, d: true }, ctx);
  assert.deepEqual(actions, [{ type: 'reconnect', resume: true }]);
  assert.equal(session.sessionId, 'S');
  assert.equal(session.seq, 4);
});

test('op 9 not resumable clears the session fields', () => {
  const input = live({ sessionId: 'S', resumeUrl: 'wss://r', seq: 4 });
  const { session, actions } = handlePayload(input, { op: 9, d: false }, ctx);
  assert.deepEqual(actions, [{ type: 'reconnect', resume: false }]);
  assert.equal(session.sessionId, null);
  assert.equal(session.resumeUrl, null);
  assert.equal(session.seq, null);
  assert.equal(input.sessionId, 'S');
});

test('invalid sessions in a row raise the streak and READY clears it', () => {
  let s = live();
  for (let i = 1; i <= 3; i++) {
    s = deepFreeze(handlePayload(s, { op: 9, d: false }, ctx).session);
    assert.equal(s.invalidStreak, i);
  }
  // A resumable invalid session is not counted.
  s = deepFreeze(handlePayload(s, { op: 9, d: true }, ctx).session);
  assert.equal(s.invalidStreak, 3);
  const ready = handlePayload(s, { op: 0, s: 1, t: 'READY', d: { session_id: 'S', resume_gateway_url: 'wss://r' } }, ctx);
  assert.equal(ready.session.invalidStreak, 0);
});

test('identifyDelayMs waits 1 to 5 seconds plus a backoff that grows with the streak', () => {
  const zero = () => 0;
  assert.equal(identifyDelayMs(live(), zero), 1000);
  assert.equal(identifyDelayMs(live({ invalidStreak: 1 }), zero), 1000);
  assert.equal(identifyDelayMs(live({ invalidStreak: 2 }), zero), 16000);
  assert.equal(identifyDelayMs(live({ invalidStreak: 9 }), zero), 901000);
  assert.equal(identifyDelayMs(live({ invalidStreak: 1 }), () => 0.5), 3000);
});

test('utcDay and nextUtcDayAt follow the UTC calendar', () => {
  const now = Date.UTC(2026, 11, 10, 23, 59);
  assert.equal(utcDay(now), '2026-12-10');
  assert.equal(nextUtcDayAt(now), Date.UTC(2026, 11, 11));
  assert.equal(utcDay(Date.UTC(2026, 11, 11)), '2026-12-11');
  assert.equal(nextUtcDayAt(Date.UTC(2026, 11, 11)), Date.UTC(2026, 11, 12));
  assert.equal(nextUtcDayAt(Date.UTC(2026, 11, 31, 12)), Date.UTC(2027, 0, 1));
});

test('countIdentify counts up to the cap within a day and starts over the next day', () => {
  const day = Date.UTC(2026, 11, 10, 8);
  let counter = null;
  for (let i = 1; i <= 3; i++) {
    const r = countIdentify(counter, day, 3);
    assert.equal(r.allowed, true);
    assert.deepEqual(r.counter, { day: '2026-12-10', count: i });
    counter = deepFreeze(r.counter);
  }
  const capped = countIdentify(counter, day + 1000, 3);
  assert.equal(capped.allowed, false);
  assert.equal(capped.counter, counter);
  const nextDay = countIdentify(counter, Date.UTC(2026, 11, 11, 0, 0, 1), 3);
  assert.equal(nextDay.allowed, true);
  assert.deepEqual(nextDay.counter, { day: '2026-12-11', count: 1 });
});

test('heartbeatAction does nothing before nextBeatAt', () => {
  const input = live({ heartbeatMs: 1000, nextBeatAt: 2000 });
  const { session, actions } = heartbeatAction(input, 1999);
  assert.deepEqual(actions, []);
  assert.deepEqual(session, input);
});

test('heartbeatAction sends a beat when due', () => {
  const input = live({ heartbeatMs: 1000, nextBeatAt: 2000, seq: 8 });
  const { session, actions } = heartbeatAction(input, 2000);
  assert.deepEqual(actions, [{ type: 'send', payload: { op: 1, d: 8 } }]);
  assert.equal(session.awaitingAck, true);
  assert.equal(session.nextBeatAt, 3000);
  assert.equal(input.awaitingAck, false);
});

test('heartbeatAction reconnects with resume when the last beat was not acked', () => {
  const input = live({ heartbeatMs: 1000, nextBeatAt: 2000, awaitingAck: true });
  const { actions } = heartbeatAction(input, 2500);
  assert.deepEqual(actions, [{ type: 'reconnect', resume: true }]);
});

test('handleClose stops on non-reconnectable codes', () => {
  for (const code of NO_RECONNECT_CODES) {
    const r = handleClose(live({ sessionId: 'S' }), code);
    assert.equal(r.next, 'stop');
  }
});

test('handleClose identifies fresh on 4007 and 4009 and clears the session', () => {
  for (const code of FRESH_IDENTIFY_CODES) {
    const input = live({ sessionId: 'S', resumeUrl: 'wss://r', seq: 5 });
    const r = handleClose(input, code);
    assert.equal(r.next, 'identify');
    assert.equal(r.session.sessionId, null);
    assert.equal(r.session.resumeUrl, null);
    assert.equal(r.session.seq, null);
    assert.equal(input.sessionId, 'S');
  }
});

test('handleClose resumes with a session id and identifies without one', () => {
  assert.equal(handleClose(live({ sessionId: 'S' }), 1006).next, 'resume');
  assert.equal(handleClose(live(), 1006).next, 'identify');
  assert.equal(handleClose(live({ sessionId: 'S' }), ZOMBIE_CLOSE_CODE).next, 'resume');
});

test('handleClose delays follow the table, cap at the last entry, and count failures', () => {
  let s = newSession({ sessionId: 'S' });
  const delays = [];
  for (let i = 0; i < 8; i++) {
    const r = handleClose(deepFreeze(s), 1006);
    delays.push(r.delayMs);
    s = r.session;
  }
  assert.deepEqual(delays, [1000, 2000, 5000, 10000, 30000, 60000, 60000, 60000]);
  assert.equal(s.failures, 8);
});

test('shardOf', () => {
  assert.equal(shardOf('81384788765712384', 1), 0);
  assert.equal(shardOf('81384788765712384', 2), Number((81384788765712384n >> 22n) % 2n));
  assert.equal(shardOf('81384788765712384', 7), Number((81384788765712384n >> 22n) % 7n));
});

const channels = new Set([roomName('g1', 'c1')]);
const msg = (extra = {}) => ({
  id: 'm1', guild_id: 'g1', channel_id: 'c1', content: 'hello',
  author: { id: 'u1', username: 'user', global_name: 'Global' },
  ...extra,
});

test('toChatMessage maps a normal message and picks the display name in order', () => {
  assert.deepEqual(toChatMessage(msg({ member: { nick: 'Nick' } }), channels), {
    messageId: 'm1', guildId: 'g1', channelId: 'c1', authorId: 'u1', name: 'Nick', content: 'hello',
  });
  assert.equal(toChatMessage(msg(), channels).name, 'Global');
  assert.equal(toChatMessage(msg({ author: { id: 'u1', username: 'user' } }), channels).name, 'user');
  assert.equal(toChatMessage(msg({ member: { nick: null } }), channels).name, 'Global');
});

test('toChatMessage returns null for each filtered case', () => {
  const { guild_id: _g, ...noGuild } = msg();
  assert.equal(toChatMessage(noGuild, channels), null);
  assert.equal(toChatMessage(msg({ author: { id: 'u1', username: 'b', bot: true } }), channels), null);
  assert.equal(toChatMessage(msg({ webhook_id: 'w1' }), channels), null);
  assert.equal(toChatMessage(msg({ channel_id: 'c2' }), channels), null);
  assert.equal(toChatMessage(msg({ content: '' }), channels), null);
});
