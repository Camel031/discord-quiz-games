import { DurableObject } from 'cloudflare:workers';
import {
  ZOMBIE_CLOSE_CODE,
  connectUrl,
  handleClose,
  handlePayload,
  heartbeatAction,
  newSession,
  shardOf,
  toChatMessage,
} from './gatewaycore.js';
import { GATEWAY_CHECK_MS } from './limits.js';
import { roomName } from './registry.js';

const NORMAL_CLOSE = 1000;
const ABNORMAL_CLOSE = 1006;

/**
 * Holds the Discord Gateway connection for one shard and forwards chat messages to the rooms
 * registered here. Storage (ctx.storage.kv): channels (roomName array), session
 * ({ sessionId, resumeUrl, seq }) and shard. The constructor never opens a socket; register
 * and alarm do. All timing uses the DO alarm.
 */
export class GatewayDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const kv = ctx.storage.kv;
    this.channels = new Set(kv.get('channels') ?? []);
    this.shard = kv.get('shard') ?? null;
    this.session = newSession(kv.get('session') ?? null);
    this.ws = null; // the current outbound socket
    this.stopped = null; // close code that ended reconnecting, until this object is evicted
    this.counts = { received: 0, forwarded: 0, dropped: 0 };
    this.openedAt = 0; // when the current socket was opened
    this.random = Math.random; // tests make the reconnect jitter exact
  }

  /** Overridden by tests with a fake socket. */
  openSocket(url) {
    return new WebSocket(url);
  }

  #log(event, extra = {}) {
    console.log(JSON.stringify({ gateway: this.shard, event, ...extra }));
  }

  #hasToken() {
    return typeof this.env.DISCORD_TOKEN === 'string' && this.env.DISCORD_TOKEN.length > 0;
  }

  #saveChannels() {
    this.ctx.storage.kv.put('channels', [...this.channels]);
  }

  #saveSession() {
    const { sessionId, resumeUrl, seq } = this.session;
    if (sessionId === null) this.ctx.storage.kv.delete('session');
    else this.ctx.storage.kv.put('session', { sessionId, resumeUrl, seq });
  }

  async register(guildId, channelId) {
    if (this.shard === null) {
      this.shard = shardOf(guildId, Number(this.env.GATEWAY_SHARDS));
      this.ctx.storage.kv.put('shard', this.shard);
    }
    this.channels.add(roomName(guildId, channelId));
    this.#saveChannels();
    if (!this.#hasToken() || this.stopped !== null) return;
    if (this.ws === null) this.#connect();
    await this.#scheduleCheck(Date.now());
  }

  async unregister(guildId, channelId) {
    this.channels.delete(roomName(guildId, channelId));
    this.#saveChannels();
    if (this.channels.size > 0) return;
    // Closing with 1000 ends the Discord session, so the saved one is useless.
    this.#closeCurrent(NORMAL_CLOSE, 'no rooms');
    this.session = newSession(null);
    this.stopped = null;
    this.#saveSession();
    await this.ctx.storage.deleteAlarm();
  }

  status() {
    return { connected: this.ws !== null, channels: this.channels.size, ...this.counts };
  }

  // Open a socket; the handshake continues when Hello arrives.
  #connect() {
    this.session = { ...this.session, heartbeatMs: null, nextBeatAt: null, awaitingAck: false };
    this.openedAt = Date.now();
    this.#log('connect', { mode: this.session.sessionId ? 'resume' : 'identify' });
    let ws;
    try {
      ws = this.openSocket(connectUrl(this.session));
    } catch (err) {
      console.error('[gateway] opening the socket failed', err);
      this.#onClose(null, ABNORMAL_CLOSE);
      return;
    }
    this.ws = ws;
    ws.addEventListener('message', (event) => this.#onMessage(ws, event.data));
    ws.addEventListener('close', (event) => this.#onClose(ws, event.code));
    ws.addEventListener('error', () => {
      console.error('[gateway] socket error');
      this.#onClose(ws, ABNORMAL_CLOSE);
    });
  }

  // Detach the current socket first, so its own close event is ignored.
  #closeCurrent(code, reason) {
    const ws = this.ws;
    this.ws = null;
    if (ws === null) return;
    try {
      ws.close(code, reason);
    } catch (err) {
      console.error(`[gateway] closing the socket with ${code} failed`, err);
    }
  }

  #onClose(ws, code) {
    if (ws !== null && ws !== this.ws) return;
    this.ws = null;
    if (this.channels.size === 0 || !this.#hasToken()) return;
    const { session, next, delayMs } = handleClose(this.session, code);
    this.session = session;
    this.#saveSession();
    if (next === 'stop') {
      this.stopped = code;
      console.error(`[gateway] closed with ${code}; not reconnecting`);
      return;
    }
    console.log(JSON.stringify({ gateway: this.shard, event: 'close', closed: code, next, delayMs }));
    this.#background(this.ctx.storage.setAlarm(Date.now() + delayMs));
  }

  #background(promise) {
    promise.catch((err) => console.error('[gateway] background task failed', err));
  }

  #onMessage(ws, data) {
    if (ws !== this.ws) return;
    let payload;
    try {
      if (typeof data !== 'string') throw new Error('not a text frame');
      payload = JSON.parse(data);
    } catch (err) {
      console.error('[gateway] ignoring a bad frame', err);
      return;
    }
    let result;
    try {
      result = handlePayload(this.session, payload, {
        now: Date.now(),
        token: this.env.DISCORD_TOKEN,
        shard: this.shard ?? 0,
        shardCount: Number(this.env.GATEWAY_SHARDS),
        random: this.random,
      });
    } catch (err) {
      console.error(`[gateway] handling op ${payload?.op} failed`, err);
      return;
    }
    this.session = result.session;
    if (payload.op === 10) this.#background(this.#scheduleCheck(Date.now()));
    if (payload.op === 0 && payload.t === 'READY') this.#log('ready');
    if (payload.op === 0 && payload.t === 'RESUMED') this.#log('resumed');
    this.#apply(result.actions, payload.op === 7 ? 'op7' : 'op9');
  }

  #apply(actions, reason) {
    for (const action of actions) {
      if (action.type === 'send') this.#send(action.payload);
      else if (action.type === 'save') this.#saveSession();
      else if (action.type === 'dispatch') this.#dispatch(action.d);
      else if (action.type === 'reconnect') {
        this.#reconnect(reason, action.resume);
        return; // the actions after a reconnect belong to the old socket
      }
    }
  }

  // Resuming reconnects at once; a fresh Identify waits 1 to 5 seconds (Discord's advice) for the alarm.
  #reconnect(reason, resume) {
    this.#log('reconnect', { reason, resume });
    this.#closeCurrent(ZOMBIE_CLOSE_CODE, 'reconnecting');
    this.#saveSession();
    if (resume) {
      this.#connect();
    } else {
      this.#background(this.ctx.storage.setAlarm(Date.now() + 1000 + this.random() * 4000));
    }
  }

  #send(payload) {
    try {
      this.ws?.send(JSON.stringify(payload));
    } catch (err) {
      console.error(`[gateway] sending op ${payload.op} failed`, err);
    }
  }

  #dispatch(d) {
    this.counts.received += 1;
    const record = toChatMessage(d, this.channels);
    if (record === null) {
      this.counts.dropped += 1;
      return;
    }
    this.counts.forwarded += 1;
    this.env.ROOM.getByName(roomName(record.guildId, record.channelId))
      .chatMessage(record)
      .catch((err) => console.error('[gateway] forwarding a message to its room failed', err));
  }

  // The next alarm is the earlier of the next heartbeat and the next periodic check.
  async #scheduleCheck(now) {
    const beat = this.session.nextBeatAt;
    await this.ctx.storage.setAlarm(beat == null ? now + GATEWAY_CHECK_MS : Math.min(beat, now + GATEWAY_CHECK_MS));
  }

  async alarm() {
    if (this.channels.size === 0) {
      this.#closeCurrent(NORMAL_CLOSE, 'no rooms');
      return;
    }
    if (!this.#hasToken() || this.stopped !== null) return;
    const now = Date.now();
    if (this.ws === null) {
      this.#connect();
    } else if (this.session.heartbeatMs === null && now - this.openedAt > 2 * GATEWAY_CHECK_MS) {
      // No Hello arrived: the socket is stuck, so replace it (resume when a session exists).
      this.#reconnect('hello-timeout', this.session.sessionId !== null);
    } else {
      const result = heartbeatAction(this.session, now);
      this.session = result.session;
      this.#apply(result.actions, 'zombie');
    }
    if (this.session.sessionId !== null) this.#saveSession();
    console.log(JSON.stringify({ gateway: this.shard, ...this.counts }));
    this.counts = { received: 0, forwarded: 0, dropped: 0 };
    // With no socket, a delayed reconnect alarm is already set and must stay.
    if (this.ws !== null) await this.#scheduleCheck(now);
  }
}
