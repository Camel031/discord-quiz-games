import { DurableObject } from 'cloudflare:workers';
import {
  CONNECTION_EARLY_SYNC_MS, CONNECTION_SYNC_MS, CONNECTS_PER_IP_PER_MINUTE, MAX_CONNECTIONS_PER_IP, MAX_CONNECTIONS_TOTAL,
} from './limits.js';
import { createWindowLimiter } from './ratelimit.js';

const NO_KEY = ''; // where connections without a client key are counted

/**
 * Counts the open WebSockets of every room, in total and per client key. There is one such object
 * for the whole site, getByName('connections'). A room asks admit() before it takes a connection
 * and calls release() when one is gone. The counts live in memory only: every CONNECTION_SYNC_MS,
 * right after a restart and soon after a refusal on the open count, the alarm asks the rooms for
 * their real numbers, so a count left over by a room that restarted lasts one sync at most.
 * Storage (ctx.storage.kv): rooms, the names of the rooms to ask.
 */
export class ConnectionsDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.limits = {
      total: MAX_CONNECTIONS_TOTAL,
      perIp: MAX_CONNECTIONS_PER_IP,
      perMinute: CONNECTS_PER_IP_PER_MINUTE,
      earlySyncMs: CONNECTION_EARLY_SYNC_MS,
    };
    this.counts = new Map(); // roomName -> Map(client key or NO_KEY -> open connections), never empty or zero
    this.total = 0;
    this.connects = null; // { limit, limiter } for perMinute
    this.rooms = new Set(ctx.storage.kv.get('rooms') ?? []);
    this.admitted = new Set(); // rooms with a new connection since the last sync began
    this.earlySyncAt = 0; // when a refusal last brought the sync forward
    if (this.rooms.size > 0) ctx.blockConcurrencyWhile(() => ctx.storage.setAlarm(Date.now()));
  }

  #saveRooms() {
    this.ctx.storage.kv.put('rooms', [...this.rooms]);
  }

  #keyTotal(key) {
    let sum = 0;
    for (const counts of this.counts.values()) sum += counts.get(key) ?? 0;
    return sum;
  }

  #setRoom(roomName, counts) {
    for (const n of this.counts.get(roomName)?.values() ?? []) this.total -= n;
    for (const n of counts.values()) this.total += n;
    if (counts.size > 0) this.counts.set(roomName, counts);
    else this.counts.delete(roomName);
  }

  // Add change (1 or -1) to one count of a room; it never goes below zero.
  #adjust(roomName, key, change) {
    const counts = new Map(this.counts.get(roomName));
    const n = (counts.get(key ?? NO_KEY) ?? 0) + change;
    if (n > 0) counts.set(key ?? NO_KEY, n);
    else counts.delete(key ?? NO_KEY);
    this.#setRoom(roomName, counts);
  }

  #connectAllowed(key, now) {
    const { perMinute } = this.limits;
    if (this.connects?.limit !== perMinute) {
      this.connects = { limit: perMinute, limiter: createWindowLimiter({ limit: perMinute, windowMs: 60_000 }) };
    }
    return this.connects.limiter.allow(key, now);
  }

  // A refusal on the open count may come from counts a restarted room left behind (Ruling T9-3),
  // so the next sync runs now instead of up to CONNECTION_SYNC_MS later, at most once per
  // limits.earlySyncMs.
  async #refuseOnCount(verdict, now) {
    if (now - this.earlySyncAt >= this.limits.earlySyncMs) {
      this.earlySyncAt = now;
      await this.ctx.storage.setAlarm(now);
    }
    return verdict;
  }

  /**
   * Count a new connection of a room. Returns 'ok', or why it is refused and not counted: 'site'
   * (the whole site is full) or 'ip' (this network has too many, or opened too many this minute).
   * A connection without a key (null) only counts towards the total.
   */
  async admit(roomName, key) {
    const now = Date.now();
    if (this.total >= this.limits.total) return this.#refuseOnCount('site', now);
    if (key !== null && this.#keyTotal(key) >= this.limits.perIp) return this.#refuseOnCount('ip', now);
    if (key !== null && !this.#connectAllowed(key, now)) return 'ip';

    this.#adjust(roomName, key, 1);
    this.admitted.add(roomName);
    if (!this.rooms.has(roomName)) {
      this.rooms.add(roomName);
      this.#saveRooms();
    }
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > now + CONNECTION_SYNC_MS) await this.ctx.storage.setAlarm(now + CONNECTION_SYNC_MS);
    return 'ok';
  }

  release(roomName, key) {
    this.#adjust(roomName, key, -1);
  }

  /** The room ended and closed every connection. */
  dropRoom(roomName) {
    this.#setRoom(roomName, new Map());
    if (this.rooms.delete(roomName)) this.#saveRooms();
  }

  status() {
    return { total: this.total, rooms: this.counts.size };
  }

  // Replace one room's counts with its own; a room that does not answer keeps the old ones.
  async #syncRoom(roomName, admittedBefore) {
    let counts;
    try {
      counts = new Map(Object.entries(await this.env.ROOM.getByName(roomName).connectionCounts()));
    } catch (err) {
      console.error(`[connections] asking room ${roomName} failed`, err.message);
      return;
    }
    // Dropped while it was asked: the room ended.
    if (!this.rooms.has(roomName)) return;
    this.#setRoom(roomName, counts);
    // The room accepts a connection only after admit() has answered, so a recent one may be
    // missing from its numbers. Such a room stays listed and the next sync counts it.
    const recent = admittedBefore.has(roomName) || this.admitted.has(roomName);
    if (counts.size === 0 && !recent) this.rooms.delete(roomName);
  }

  async alarm() {
    const admittedBefore = this.admitted;
    this.admitted = new Set();
    // The networks whose minute has passed are forgotten, so their keys do not pile up; the
    // others keep their window, since a sync can now come early.
    this.connects?.limiter.prune(Date.now());
    await Promise.all([...this.rooms].map((roomName) => this.#syncRoom(roomName, admittedBefore)));
    this.#saveRooms();
    if (this.rooms.size > 0) await this.ctx.storage.setAlarm(Date.now() + CONNECTION_SYNC_MS);
  }
}
