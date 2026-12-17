import { DurableObject } from 'cloudflare:workers';
import {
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
} from './gatewaycore.js';
import { GATEWAY_CHECK_MS, IDENTIFY_DAILY_BUDGET, RECONCILE_MS } from './limits.js';
import { cleanupGuilds, removeGuild } from './privacy.js';
import { roomName } from './registry.js';

const NORMAL_CLOSE = 1000;
const ABNORMAL_CLOSE = 1006;
// The stopped value while this shard's Identify calls for the UTC day are used up.
const IDENTIFY_CAP = 'identify-cap';

/**
 * Holds the Discord Gateway connection for one shard and forwards chat messages to the rooms
 * registered here; READY and GUILD_DELETE also start the data deletion of servers the bot left.
 * Storage (ctx.storage.kv): channels (roomName array), session ({ sessionId, resumeUrl, seq }),
 * shard, identify ({ day, count }: Identify calls on that UTC day), reconciledAt (the last check
 * of the channels against their rooms) and reconnectAt (the time of a delayed connect that is
 * waiting for its alarm). The constructor never opens a socket; register and alarm do. All timing
 * uses the DO alarm.
 */
export class GatewayDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const kv = ctx.storage.kv;
    this.channels = new Set(kv.get('channels') ?? []);
    this.shard = kv.get('shard') ?? null;
    this.session = newSession(kv.get('session') ?? null);
    // Channels stored before the checks existed are checked at the first alarm.
    this.reconciledAt = kv.get('reconciledAt') ?? 0;
    this.ws = null; // the current outbound socket
    // A close code that ended reconnecting, until this object is evicted, or IDENTIFY_CAP until
    // the next UTC day's alarm.
    this.stopped = null;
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

  #saveReconciledAt(now) {
    this.reconciledAt = now;
    this.ctx.storage.kv.put('reconciledAt', now);
  }

  async register(guildId, channelId) {
    if (this.shard === null) {
      this.shard = shardOf(guildId, Number(this.env.GATEWAY_SHARDS));
      this.ctx.storage.kv.put('shard', this.shard);
    }
    // The first channel starts the check clock, so a room that is still opening is not checked yet.
    if (this.channels.size === 0) this.#saveReconciledAt(Date.now());
    this.channels.add(roomName(guildId, channelId));
    this.#saveChannels();
    if (!this.#hasToken() || this.stopped !== null) return;
    if (this.ws === null) {
      const now = Date.now();
      // A delayed connect (a reconnect backoff or the identify cap) keeps its time; its alarm connects.
      if ((this.ctx.storage.kv.get('reconnectAt') ?? 0) > now) return;
      if (!this.session.sessionId) {
        // Checked without counting: the Identify itself is counted at Hello.
        const stored = this.ctx.storage.kv.get('identify') ?? null;
        if (!countIdentify(stored, now, this.#identifyCap()).allowed) {
          await this.#stopForCap(now, stored?.count ?? 0);
          return;
        }
      }
      this.#connect();
      // The new socket's Hello timeout. A socket that failed to open left a reconnect alarm, which
      // must stay; a socket that was already there keeps the alarm it has.
      if (this.ws !== null) await this.#scheduleCheck(Date.now());
    }
  }

  async unregister(guildId, channelId) {
    this.channels.delete(roomName(guildId, channelId));
    this.#saveChannels();
    if (this.channels.size > 0) return;
    await this.#disconnect();
  }

  // With no channel left: closing with 1000 ends the Discord session, so the saved one is useless.
  async #disconnect() {
    this.#closeCurrent(NORMAL_CLOSE, 'no rooms');
    this.session = newSession(null);
    this.stopped = null;
    this.#saveSession();
    this.ctx.storage.kv.delete('reconnectAt');
    await this.ctx.storage.deleteAlarm();
  }

  status() {
    const identify = this.ctx.storage.kv.get('identify');
    const identifiesToday = identify?.day === utcDay(Date.now()) ? identify.count : 0;
    return { connected: this.ws !== null, channels: this.channels.size, identifiesToday, stopped: this.stopped, ...this.counts };
  }

  // Open a socket; the handshake continues when Hello arrives.
  #connect() {
    this.ctx.storage.kv.delete('reconnectAt');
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
    this.#background(this.#scheduleConnect(Date.now() + delayMs));
  }

  // A delayed connect: a reconnect backoff or the identify cap. Its time is stored with the alarm,
  // so a register before then, even after an eviction, neither connects early nor moves the alarm.
  #scheduleConnect(at) {
    this.ctx.storage.kv.put('reconnectAt', at);
    return this.ctx.storage.setAlarm(at);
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
      // Only the error's name and the frame's size: a JSON error message quotes its input, which
      // can be a chat message and its author's ID.
      const size = typeof data === 'string' ? `${data.length} characters` : `${data?.byteLength ?? 0} bytes`;
      console.error(`[gateway] ignoring a bad frame (${err.name}, ${size})`);
      return;
    }
    // A Hello without a session means an Identify, which has to fit in the daily cap first.
    if (payload?.op === 10 && !this.session.sessionId && !this.#countIdentify(Date.now())) return;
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

  /**
   * Count an Identify against this shard's share of the daily budget. The count is stored before
   * the Identify is sent, so an eviction cannot let extra ones through. When the share is used up
   * the socket closes and the shard stays stopped until the next UTC day's alarm.
   */
  #countIdentify(now) {
    let result;
    try {
      result = countIdentify(this.ctx.storage.kv.get('identify') ?? null, now, this.#identifyCap());
      if (result.allowed) this.ctx.storage.kv.put('identify', result.counter);
    } catch (err) {
      // Not counted, so not sent: the alarm's Hello timeout replaces this socket and tries again.
      console.error('[gateway] counting an Identify failed', err);
      return false;
    }
    if (result.allowed) return true;
    this.#background(this.#stopForCap(now, result.counter?.count ?? 0));
    return false;
  }

  #identifyCap() {
    return Math.floor(IDENTIFY_DAILY_BUDGET / Number(this.env.GATEWAY_SHARDS));
  }

  // The day's share is used up: no socket and one log line; the next UTC day's alarm connects.
  #stopForCap(now, count) {
    const resumeAt = nextUtcDayAt(now);
    this.#closeCurrent(NORMAL_CLOSE, 'daily identify cap');
    this.stopped = IDENTIFY_CAP;
    console.error(`[gateway] daily identify cap reached; waiting until ${new Date(resumeAt).toISOString()}`);
    this.#log('identify-cap', { count });
    return this.#scheduleConnect(resumeAt);
  }

  #apply(actions, reason) {
    for (const action of actions) {
      if (action.type === 'send') this.#send(action.payload);
      else if (action.type === 'save') this.#saveSession();
      else if (action.type === 'guilds') this.#background(this.#cleanup(action.ids));
      else if (action.type === 'dispatch' && action.event === 'GUILD_DELETE') this.#guildDeleted(action.d);
      else if (action.type === 'dispatch') this.#dispatch(action.d);
      else if (action.type === 'reconnect') {
        this.#reconnect(reason, action.resume);
        return; // the actions after a reconnect belong to the old socket
      }
    }
  }

  // Resuming reconnects at once; a fresh Identify waits for the alarm (identifyDelayMs: 1 to 5
  // seconds, longer after repeated invalid sessions).
  #reconnect(reason, resume) {
    this.#log('reconnect', { reason, resume });
    this.#closeCurrent(ZOMBIE_CLOSE_CODE, 'reconnecting');
    this.#saveSession();
    if (resume) {
      this.#connect();
    } else {
      this.#background(this.#scheduleConnect(Date.now() + identifyDelayMs(this.session, this.random)));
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

  /**
   * After a READY: remove the data of this shard's servers that the READY list no longer has. The
   * servers of the registered channels let cleanupGuilds tell a faulty list from a real one.
   */
  async #cleanup(presentIds) {
    const registeredGuildIds = [...new Set([...this.channels].map((name) => name.split(':')[0]))];
    const { removed, remaining, skipped } = await cleanupGuilds(this.env, {
      shard: this.shard ?? 0,
      shardCount: Number(this.env.GATEWAY_SHARDS),
      presentIds,
      registeredGuildIds,
    });
    // remaining: servers left for the next READY (not reached in this run, failed, or with room
    // records left).
    this.#log('cleanup', { removed: removed.length, remaining, skipped });
  }

  // The bot left a server, or the server is only unavailable for a while (an outage): only the
  // first deletes its data. Not a chat message, so the message counts leave it out.
  #guildDeleted(d) {
    if (d?.unavailable === true || typeof d?.id !== 'string') return;
    this.#background(
      removeGuild(this.env, d.id).then(({ erased, remaining }) => this.#log('guild-delete', { guild: d.id, erased, remaining })),
    );
  }

  // The next alarm is the earlier of the next heartbeat and the next periodic check.
  async #scheduleCheck(now) {
    const beat = this.session.nextBeatAt;
    await this.ctx.storage.setAlarm(beat == null ? now + GATEWAY_CHECK_MS : Math.min(beat, now + GATEWAY_CHECK_MS));
  }

  /**
   * Drop the channels whose room is neither open nor ending, so a room that ended without
   * unregistering (or never finished opening) is not forwarded to forever. A room that cannot be
   * asked keeps its channel until the next check. The last channel dropped disconnects, as the
   * last unregister does.
   */
  async #reconcile(now) {
    const names = [...this.channels];
    const results = await Promise.allSettled(names.map((name) => this.env.ROOM.getByName(name).info()));
    let dropped = 0;
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') {
        console.error('[gateway] checking a room failed', result.reason);
      } else if (!result.value.open && !result.value.ending) {
        // Delete one by one: a channel registered during the check stays.
        this.channels.delete(names[i]);
        dropped += 1;
      }
    }
    this.#saveChannels();
    this.#saveReconciledAt(now);
    if (dropped > 0) this.#log('reconcile', { dropped, kept: names.length - dropped });
    if (this.channels.size === 0) await this.#disconnect();
  }

  async alarm() {
    if (this.channels.size === 0) {
      this.#closeCurrent(NORMAL_CLOSE, 'no rooms');
      return;
    }
    const reconnectAt = this.ctx.storage.kv.get('reconnectAt') ?? null;
    // Before the stopped check, so a stopped shard still lets go of channels whose rooms are gone.
    if (Date.now() >= this.reconciledAt + RECONCILE_MS) {
      await this.#reconcile(Date.now());
      if (this.channels.size === 0) return;
    }
    // A close, an invalid session or the identify cap while the check waited set a later connect
    // with an alarm of its own; this alarm neither connects before it nor ends the cap.
    const delayed = (this.ctx.storage.kv.get('reconnectAt') ?? null) !== reconnectAt;
    // The identify cap's alarm comes at the next UTC day. Connecting checks the cap again, so an
    // earlier alarm that clears this costs a socket, never an Identify.
    if (this.stopped === IDENTIFY_CAP && !delayed) this.stopped = null;
    if (!this.#hasToken() || this.stopped !== null) return;
    const now = Date.now();
    if (this.ws === null) {
      if (!delayed) this.#connect();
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
