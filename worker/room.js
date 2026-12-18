import { DurableObject } from 'cloudflare:workers';
import { createLocalRoom } from '../games/shared/localroom.js';
import { handleChat } from './chat.js';
import { CLIENT_HEADER } from './clientkey.js';
import { devRecorder, getDiscord } from './discord.js';
import { GAMES, GAME_KEYS, gameByKey } from './games.js';
import { shardOf } from './gatewaycore.js';
import { globalDay, globalRows, newGlobalState, notePlayer, scoreCopy, uncreditedPlayers } from './globalcredit.js';
import { getGuildSettings } from './guilds.js';
import {
  ALARM_RETRY_BASE_MS,
  ALARM_RETRY_MAX_MS,
  CLIENT_MESSAGE_LIMIT,
  CLIENT_MESSAGE_WINDOW_MS,
  HELLO_TIMEOUT_MS,
  HOST_COMMANDS_PER_SECOND,
  HOST_MESSAGE_LIMIT,
  IDLE_MS,
  LIFETIME_MS,
  LOBBY_HEARTBEAT_MS,
  LOBBY_REFRESH_MS,
  MAX_VIEWERS_PER_ROOM,
  PLAYER_MESSAGE_LIMIT,
  PLAYER_MESSAGE_WINDOW_MS,
  REACTION_BLOCK_MS,
  RECENT_MESSAGE_IDS,
  RECONCILE_MS,
  RESYNC_MIN_MS,
} from './limits.js';
import { deleteLobbyRoom, upsertLobbyRoom } from './lobby.js';
import { getPublicUserIds } from './profiles.js';
import { parseClientMessage, snapshotMessage } from './protocol.js';
import { createWindowLimiter } from './ratelimit.js';
import { REACTIONS, blockFor, enqueue, newReactionQueue, retryLater, takeReady } from './reactions.js';
import { closeRoom, findOpenRoom, hashSecret, newHostSecret, roomName } from './registry.js';
import { loadRoom, saveRoom } from './roomstore.js';
import {
  batchApplied, batchFailed, dropScores, newScoreBuffer, nextFlushAt, recordPending, takeBatch,
} from './scorebuffer.js';
import { applyScoreBatch } from './scores.js';
import { dropFromTally, recordGuess, topPlayers } from './tally.js';
import { FINAL_STANDINGS, leaderboardText, roomSummaryMessages } from './texts.js';

const HOST_NAME = '主持人';

const PING = '{"type":"ping"}';
const PONG = '{"type":"pong"}';
const SUMMARY_TOP = 10;

// WebSocket close codes from the plan's Global Constraints.
const ROOM_FULL = 4001;
const BAD_HOST = 4003;
const ROOM_GONE = 4004;
const TOO_MANY = 4029;
const POLICY = 1008;

// The stored parts a chat message saves; summary exists only once the room has ended. An open room
// also stores global (its leaderboard part), which is saved only when it changes (Ruling P-B1):
// most messages do not change it, and storage writes are the first Free-plan limit to run out.
const OPEN_PARTS = ['meta', 'room', 'tally', 'recent', 'announced', 'reactions', 'scores'];
// Host actions after which the scores are written at once (design 10.1: switching games, finishing one).
const SCORE_WRITE_ACTIONS = ['switch', 'finish'];
// An ending room writes its scores in at most this many batches (an inflight one, then pending;
// then the leaderboard points of players who first scored while a write read D1).
const END_FLUSH_ATTEMPTS = 3;
// Recorder calls whose first argument is a channel ID.
const CHANNEL_METHODS = ['addReaction', 'postMessage'];
// Room events that change what a listed room's lobby row shows (the current game and its progress).
const LOBBY_EVENTS = ['found', 'switch', 'reset'];

// Discord 403 codes meaning the bot itself may not react in the channel (50001 Missing Access,
// 50013 Missing Permissions); other 403s, such as 90001 (an author blocked the bot), are per message.
const NO_ACCESS_CODES = [50001, 50013];

const encoder = new TextEncoder();

// The summary goes to every viewer and is stored, so its rows keep only what the end text and the
// page show; Discord user IDs stay in the tally.
const summaryRow = ({ name, points, correct, attempts }) => ({ name, points, correct, attempts });

// How long a room waits before it tries its end again, after the given number of failures.
const endRetryDelay = (failures) => Math.min(ALARM_RETRY_BASE_MS * 2 ** (failures - 1), ALARM_RETRY_MAX_MS);

// A failed end whose next try could not be stored or scheduled, so nothing would try it again. An
// end started by the alarm throws this on, and the runtime retries that alarm.
class EndRetryNotSet extends Error {
  constructor(endError, setError) {
    super(`${endError.message}; the next try could not be set: ${setError.message}`, { cause: setError });
    this.name = 'EndRetryNotSet';
  }
}

function closeSocket(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch (err) {
    console.error(`[room] closing a socket with ${code} failed`, err);
  }
}

function sendText(ws, text) {
  try {
    ws.send(text);
  } catch (err) {
    console.error('[room] sending to a socket failed', err);
  }
}

const sendJson = (ws, message) => sendText(ws, JSON.stringify(message));

/**
 * One public room, named roomName(guildId, channelId). It wraps a LocalRoom, talks to browsers
 * over hibernatable WebSockets and keeps everything in ctx.storage.kv, so an evicted object
 * comes back as the same room. Only the rate limiters and the released connection ids live in
 * memory alone; a connection the room closed itself also keeps its release in its attachment.
 */
export class RoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.chatLimiter = createWindowLimiter({ limit: PLAYER_MESSAGE_LIMIT, windowMs: PLAYER_MESSAGE_WINDOW_MS });
    this.hostLimiter = createWindowLimiter({ limit: HOST_COMMANDS_PER_SECOND, windowMs: 1000 });
    this.messageLimiter = createWindowLimiter({ limit: CLIENT_MESSAGE_LIMIT, windowMs: CLIENT_MESSAGE_WINDOW_MS });
    // A host page that proved its secret (Ruling T9-2).
    this.hostMessageLimiter = createWindowLimiter({ limit: HOST_MESSAGE_LIMIT, windowMs: CLIENT_MESSAGE_WINDOW_MS });
    this.released = new Set(); // ids of the connections the counter no longer counts
    this.ending = null; // the end() in progress, if any
    this.scoreWrite = null; // the score write in progress, if any; it resolves to its error or null
    this.lobbyWrite = null; // the lobby row write in progress, if any; it never rejects
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    ctx.blockConcurrencyWhile(async () => this.#load());
  }

  #load() {
    const record = loadRoom(this.ctx.storage.kv);
    this.meta = record?.meta ?? null;
    this.tally = record?.tally ?? {};
    this.recent = record?.recent ?? [];
    this.announced = record?.announced ?? [];
    this.reactions = record?.reactions ?? null;
    // Also kept by a half-ended room, which still has to write it.
    this.scores = record?.scores ?? newScoreBuffer();
    this.global = record?.global ?? newGlobalState();
    this.summary = record?.summary ?? null;
    // An inflight batch at load time is a write a restart cut off; it goes out at the next alarm.
    if (this.scores.inflight !== null && this.scores.retryAt === null) this.scores.retryAt = Date.now();
    this.room = null; // non-null exactly while the room is open
    this.visibleImages = new Set(); // festival item IDs whose image may be served
    // lobbyAt is a listed room's last lobby write (also a failed one), lobbyDirty whether its row is
    // out of date. A lobby write stores nothing but the next alarm; lobbyAt reaches storage only
    // inside meta, whenever meta is saved anyway (a chat message, the periodic check; Ruling P-B28).
    // So a room that starts again (after hibernation or an eviction) has a lobbyAt that may be older
    // than the real one, never newer: it may write early, never late. It cannot tell what changed,
    // so it counts as changed. In memory, lobbyAt is kept apart from meta, so the record of an
    // ended room never carries it.
    this.lobbyAt = this.meta?.lobbyAt ?? null;
    if (this.meta !== null) delete this.meta.lobbyAt;
    this.lobbyDirty = true;
    if (record?.room && this.meta.endedAt == null && this.meta.endingAt == null) {
      this.room = this.#buildRoom(record.room.current);
      this.room.restore(record.room);
      const { found, revealed, missed } = this.room.exportState().games.festivals;
      for (const [id] of found) this.visibleImages.add(id);
      if (revealed) for (const item of missed) this.visibleImages.add(item.id);
    }
  }

  #buildRoom(current) {
    const room = createLocalRoom({
      current,
      now: Date.now,
      hostName: HOST_NAME,
      revealItem: (key, item) => this.#revealItem(key, item),
    });
    for (const { key, rules, answers } of GAMES) room.add({ key, rules, answers });
    // Every game is blank here, so these snapshots are cheap; totals never change.
    this.totals = Object.fromEntries(GAME_KEYS.map((key) => [key, room.snapshot(key).total]));
    room.subscribe((event) => this.#onRoomEvent(event));
    return room;
  }

  // Band images are served by the worker only after it asks this room (canShowImage); the room
  // object id in the URL lets the worker reach this room without a D1 lookup.
  #revealItem(key, item) {
    if (key !== 'festivals' || !item.image) return item;
    return { ...item, image: `img/${item.id}.webp?room=${this.meta.code}&r=${this.ctx.id.toString()}` };
  }

  #onRoomEvent(event) {
    if (event.game === 'festivals') {
      if (event.kind === 'found') this.visibleImages.add(event.entry.item.id);
      else if (event.kind === 'reveal') for (const item of event.missed) this.visibleImages.add(item.id);
      else if (event.kind === 'reset') this.visibleImages.clear();
    }
    if (event.kind === 'reset') this.announced = this.announced.filter((key) => key !== event.game);
    if (LOBBY_EVENTS.includes(event.kind)) this.lobbyDirty = true;
    this.#broadcast(event);
  }

  #isOpen() {
    return this.room !== null;
  }

  // Listed in the public lobby: only an open room writes its row (Ruling P-B5).
  #listed() {
    return this.#isOpen() && this.meta.lobby === true;
  }

  // When a listed room writes its lobby row next: a refresh after the last write once something
  // changed, a heartbeat after it otherwise; counted from the opening while no write is known.
  #lobbyDueAt() {
    const last = this.lobbyAt ?? this.meta.createdAt;
    return last + (this.lobbyDirty ? LOBBY_REFRESH_MS : LOBBY_HEARTBEAT_MS);
  }

  // The lobby row as the room is now: its current game, that game's progress and the viewers.
  #lobbyRow(now) {
    const { code, guildId, guildName, createdAt } = this.meta;
    const game = this.room.current;
    return {
      code,
      guildId,
      guildName,
      game,
      found: this.#foundCounts()[game],
      total: this.totals[game],
      viewers: this.#sockets(['viewer']).length,
      createdAt,
      updatedAt: now,
    };
  }

  /**
   * Write the room's lobby row. The change flag is cleared before the write, so a change during it
   * brings the next one; a failure is logged and sets the flag again. Either way lobbyAt becomes
   * now, so the next try is a refresh later and the alarm never fires in a loop (Ruling P-B19).
   * Nothing is stored here: lobbyAt goes into meta with its next save (Ruling P-B28).
   */
  async #writeLobby(now) {
    const meta = this.meta;
    const row = this.#lobbyRow(now);
    this.lobbyDirty = false;
    const write = upsertLobbyRoom(this.env.DB, row).then(
      () => true,
      (err) => {
        // Also a rejection that is not an Error must not make lobbyWrite reject.
        console.error('[room] writing the lobby row failed; it is tried again later', err?.message ?? err);
        return false;
      },
    );
    this.lobbyWrite = write;
    const written = await write;
    if (this.lobbyWrite === write) this.lobbyWrite = null;
    // The room ended meanwhile; its end took the row out after this write (#finish).
    if (this.meta !== meta) return;
    if (!written) this.lobbyDirty = true;
    this.lobbyAt = now;
  }

  // A viewer came or went: a listed room writes its row a refresh after its last write.
  async #viewersChanged() {
    if (!this.#listed()) return;
    this.lobbyDirty = true;
    await this.#scheduleAlarm(Date.now());
  }

  async #socketGone(ws) {
    if (ws.deserializeAttachment()?.role === 'viewer') await this.#viewersChanged();
  }

  // Everyone was told the room ended (endingAt is stored), but closing it in D1 or storage failed.
  #isHalfEnded() {
    return this.meta !== null && this.meta.endingAt != null && this.meta.endedAt == null;
  }

  // A listed room's meta carries lobbyAt as well (Ruling P-B28); no save happens for it alone.
  #save(parts) {
    const record = {};
    for (const part of parts) record[part] = part === 'room' ? this.room.exportState() : this[part];
    if (record.meta !== undefined && this.#listed()) record.meta = { ...this.meta, lobbyAt: this.lobbyAt };
    saveRoom(this.ctx.storage.kv, record);
  }

  // getWebSockets() also lists closed sockets: one the room closed until the browser answers, which
  // it may never do, and one the browser closed until webSocketClose has finished. Only #announceEnd
  // needs those too.
  #openSockets() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  #sockets(roles) {
    return this.#openSockets().filter((ws) => roles.includes(ws.deserializeAttachment()?.role));
  }

  // When each connection that has not said hello yet is closed, as [socket, time].
  #helloDeadlines() {
    return this.#openSockets()
      .map((ws) => [ws, ws.deserializeAttachment()])
      .filter(([, attachment]) => attachment.role === 'pending')
      .map(([ws, { at }]) => [ws, at + HELLO_TIMEOUT_MS]);
  }

  #broadcast(message) {
    const text = JSON.stringify(message);
    for (const ws of this.#sockets(['viewer', 'host'])) sendText(ws, text);
  }

  #foundCounts() {
    const { games } = this.room.exportState();
    return Object.fromEntries(GAME_KEYS.map((key) => [key, games[key].foundCounted]));
  }

  // A room stored before the checks existed counts as checked when it was created.
  #checkedAt() {
    return this.meta.checkedAt ?? this.meta.createdAt;
  }

  // The alarm wakes the room at the earliest of its lifetime end, its idle end, its next check,
  // the next reaction, the next score write, the next hello deadline and, for a listed room, its
  // next lobby write. A room that is ending has only its next try at the end left, which
  // #endFailed sets.
  async #scheduleAlarm(now) {
    if (!this.#isOpen()) return;
    const times = [
      this.meta.createdAt + LIFETIME_MS,
      this.meta.lastActivityAt + IDLE_MS,
      this.#checkedAt() + RECONCILE_MS,
      ...this.#helloDeadlines().map(([, at]) => at),
    ];
    if (this.reactions.items.length > 0) {
      // Look ahead on a copy: takeReady changes the queue it is given.
      const { ready, nextAt } = takeReady(structuredClone(this.reactions), now);
      times.push(ready.length > 0 ? now : nextAt);
    }
    const flushAt = nextFlushAt(this.scores);
    if (flushAt !== null) times.push(flushAt);
    if (this.#listed()) times.push(this.#lobbyDueAt());
    await this.ctx.storage.setAlarm(Math.min(...times));
  }

  /**
   * Write one batch of scores to D1. Only one write runs at a time; a call during a write waits
   * for that one. The batch is stored before it is sent and keeps its seq until D1 has it, so a
   * crash at any point neither loses it nor counts it twice. A failure is logged and retried by
   * the alarm; with strict the error is thrown as well.
   */
  async #flushScores(now, { strict = false } = {}) {
    this.scoreWrite ??= this.#writeScores(now).finally(() => {
      this.scoreWrite = null;
    });
    const error = await this.scoreWrite;
    if (error !== null && strict) throw error;
  }

  async #writeScores(now) {
    let batch;
    try {
      batch = await this.#takeScoreBatch(now);
    } catch (err) {
      // Nothing was taken: the pending scores wait for the retry.
      console.error('[room] reading the leaderboard settings or profiles failed', err.message);
      batchFailed(this.scores, now);
      this.#save(['scores']);
      return err;
    }
    if (batch === null) return null;
    const { code: roomCode, guildId } = this.meta;
    try {
      // The batch is { seq, games, globalRows, day }; one without leaderboard points, or stored
      // before 3b, has only seq and games.
      await applyScoreBatch(this.env.DB, { ...batch, roomCode, guildId, now });
      batchApplied(this.scores);
      return null;
    } catch (err) {
      console.error('[room] writing scores failed', err.message);
      batchFailed(this.scores, now);
      return err;
    } finally {
      this.#save(['scores']);
    }
  }

  // The tally the leaderboard part is worked out from: the room's own, or an ending room's copy of
  // it ({} for an ending room stored before the copy existed).
  #creditSource() {
    return (this.#isOpen() ? this.tally : this.global.endTally) ?? {};
  }

  /**
   * Take the next batch and store it. A new batch carries its part of the cross-server
   * leaderboard, worked out from the tally (an ending room's copy of it) after reading the server's
   * switch and which players are public; a read that fails throws before anything is taken. The
   * new credited is stored together with the batch, so after a crash the points are counted once
   * or not yet. Leaderboard points alone, with nothing pending, make a batch too (Ruling P-B13).
   */
  async #takeScoreBatch(now) {
    const waiting = uncreditedPlayers(this.global, this.#creditSource());
    // An inflight batch is retried as it was taken. Without leaderboard points to look at (always
    // so below the threshold, Ruling P-B12) nothing is read.
    if (this.scores.inflight !== null || waiting.size === 0) {
      const batch = takeBatch(this.scores);
      this.#save(['scores']);
      return batch;
    }
    const { leaderboard } = await getGuildSettings(this.env.DB, this.meta.guildId);
    const publicIds = leaderboard ? await getPublicUserIds(this.env.DB, [...waiting]) : new Set();
    // No await from here on: the rows, the batch and credited come from the scores as they are
    // now, answers that came during the reads included (Ruling P-B13). A player who first scored
    // during the reads was not looked up and keeps their credited for a later batch.
    const { rows, credited } = globalRows({
      state: this.global,
      tally: this.#creditSource(),
      eligible: leaderboard,
      readIds: waiting,
      publicIds,
    });
    const batch = takeBatch(this.scores, { globalRows: rows, day: globalDay(now) });
    this.global.credited = credited;
    this.#save(['scores', 'global']);
    return batch;
  }

  // Before an ending room is closed: an inflight batch, then the pending scores and the leaderboard
  // points not looked at yet, until nothing waits.
  async #writeLastScores() {
    for (let i = 0; i < END_FLUSH_ATTEMPTS; i += 1) {
      await this.#flushScores(Date.now(), { strict: true });
      // Look on a copy: takeBatch would make pending inflight.
      const batchWaits = takeBatch(structuredClone(this.scores)) !== null;
      if (!batchWaits && uncreditedPlayers(this.global, this.#creditSource()).size === 0) return;
    }
    throw new Error('scores are still waiting to be written');
  }

  // Send the reactions the queue allows now. The queue is saved before sending, so a crash
  // can lose a reaction but never send one twice.
  async #flushReactions(now) {
    if (!this.#isOpen()) return;
    const { ready } = takeReady(this.reactions, now);
    if (ready.length === 0) return;
    this.#save(['reactions']);
    const discord = getDiscord(this.env);
    for (const [i, item] of ready.entries()) {
      const res = await discord.addReaction(item.channelId, item.messageId, REACTIONS[item.status]);
      const blocked = res.blocked || (res.status === 403 && NO_ACCESS_CODES.includes(res.code));
      // Any other failure (logged by the client), including a 403 for one author, drops only this reaction.
      if (res.ok || (!blocked && res.retryAfterMs === undefined)) continue;
      if (!this.#isOpen()) return;
      const at = Date.now();
      if (blocked) {
        blockFor(this.reactions, at, REACTION_BLOCK_MS);
      } else {
        // Put this reaction and the ones not tried yet back in front, in order.
        for (const left of ready.slice(i).reverse()) retryLater(this.reactions, left, at, res.retryAfterMs);
      }
      this.#save(['reactions']);
      return;
    }
  }

  #remember(messageId) {
    this.recent.push(messageId);
    if (this.recent.length > RECENT_MESSAGE_IDS) this.recent.splice(0, this.recent.length - RECENT_MESSAGE_IDS);
  }

  #summary() {
    const { games } = this.room.exportState();
    return {
      games: GAMES.map(({ key, title }) => ({
        key,
        title,
        found: games[key].foundCounted,
        total: this.totals[key],
        top: topPlayers(this.tally, key, SUMMARY_TOP).map(summaryRow),
      })),
    };
  }

  async #runCommand({ action, game, item, text }) {
    if (!this.#isOpen()) throw new Error('room is not open');
    if (game !== undefined && !gameByKey(game)) throw new Error(`unknown game: ${game}`);
    const result = this.room.command({ action, game, item, text });
    const now = Date.now();
    this.meta.lastActivityAt = now;
    this.#save(['meta', 'room', 'announced']);
    // A failed write is logged and retried by the alarm; the command itself succeeded. While a
    // failed batch waits for its retry time the command does not wait for D1 again.
    const waiting = this.scores.retryAt !== null && this.scores.retryAt > now;
    if (SCORE_WRITE_ACTIONS.includes(action) && !waiting) await this.#flushScores(now);
    await this.#scheduleAlarm(now);
    return result ?? null;
  }

  async #isHostToken(token) {
    if (typeof token !== 'string') return false;
    const given = encoder.encode(await hashSecret(token));
    const expected = encoder.encode(this.meta.hostHash);
    return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
  }

  // Tell the Gateway DO of this guild's shard about the channel; nothing happens without a Discord token.
  async #gatewayCall(guildId, method, ...args) {
    const token = this.env.DISCORD_TOKEN;
    if (typeof token !== 'string' || token.length === 0) return;
    const shard = shardOf(guildId, Number(this.env.GATEWAY_SHARDS));
    await this.env.GATEWAY.getByName(`gateway:${shard}`)[method](...args);
  }

  // Call the site's connection counter about this room. Its limits are soft: a failure is logged,
  // returns undefined and stops nobody, and the counter's next sync puts the numbers right.
  async #counterCall(method, ...args) {
    try {
      const name = roomName(this.meta.guildId, this.meta.channelId);
      return await this.env.CONNECTIONS.getByName('connections')[method](name, ...args);
    } catch (err) {
      console.error(`[room] connection counter ${method} failed`, err.message);
      return undefined;
    }
  }

  // Tell the counter that an accepted connection is gone, once. An ended room was dropped as a whole.
  // With store the release is also kept in the socket's attachment, which outlives this.released.
  async #release(ws, { store = false } = {}) {
    const attachment = ws.deserializeAttachment();
    if (!this.#isOpen() || attachment.released === true || this.released.has(attachment.id)) return;
    this.released.add(attachment.id);
    if (store) ws.serializeAttachment({ ...attachment, released: true });
    await this.#counterCall('release', attachment.key);
  }

  // Close a connection the room accepted and give its count back now: the browser may answer the
  // close late or never, and once a sync of the counter no longer counts the socket, a late
  // release would free the place of another connection with the same key. The browser's close may
  // also come after a hibernation or an eviction (which empty this.released) or after the alarm
  // forgot the socket, so the release is stored with the socket. The socket is marked closed at
  // once, as the hello timeout does: the browser's close (webSocketClose) may come during the
  // release or later, and must not count a viewer as gone a second time.
  async #drop(ws, code, reason) {
    const attachment = ws.deserializeAttachment();
    ws.serializeAttachment({ ...attachment, role: 'closed' });
    closeSocket(ws, code, reason);
    await this.#release(ws, { store: true });
    if (attachment?.role === 'viewer') await this.#viewersChanged();
  }

  // Forget the message windows of players and connections that have passed, and the releases of
  // connections that are gone; they live in memory only and would pile up over a long room.
  #forgetGone(now) {
    this.chatLimiter.prune(now);
    this.messageLimiter.prune(now);
    this.hostMessageLimiter.prune(now);
    const live = new Set(this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment().id));
    for (const id of this.released) if (!live.has(id)) this.released.delete(id);
  }

  /**
   * The periodic check of an open room. A room whose code D1 no longer lists as open in this
   * channel ends itself; otherwise it registers its channel again, which changes nothing for a
   * Gateway that has it and brings it back to one that dropped it. A failed D1 read or Gateway
   * call is logged and waits for the next check.
   */
  async #check(now) {
    const meta = this.meta;
    let orphaned = false;
    try {
      const row = await findOpenRoom(this.env.DB, meta.code);
      // The room ended meanwhile (also while the alarm sent reactions): its channel must not be
      // registered again after the end's unregister.
      if (this.meta !== meta || !this.#isOpen()) return;
      orphaned = row === null || row.guildId !== meta.guildId || row.channelId !== meta.channelId;
      if (!orphaned) await this.#gatewayCall(meta.guildId, 'register', meta.guildId, meta.channelId);
    } catch (err) {
      console.error('[room] checking the room failed', err.message);
    }
    // The room ended (and maybe opened again) meanwhile, so the answer is about a room that is gone.
    if (this.meta !== meta) return;
    meta.checkedAt = now;
    this.#save(['meta']);
    if (orphaned) await this.#endFromAlarm('orphaned');
  }

  /**
   * Open a room in this channel. With lobby true (the server's lobby is on and it is not blocked)
   * the room is listed under guildName and writes its lobby row at once; a failure of that write
   * is logged and the alarm tries again, the open still succeeds (Ruling P-B5).
   */
  async open({ code, guildId, channelId, hostUserId, game, now, lobby = false, guildName = null }) {
    const current = game ?? GAME_KEYS[0];
    if (!gameByKey(current)) throw new Error(`unknown game: ${current}`);
    const listed = lobby === true;
    // lobby_rooms needs a name: checked before anything changes.
    if (listed && (typeof guildName !== 'string' || guildName.length === 0)) throw new Error('a listed room needs the server name');
    const hostSecret = newHostSecret();
    const hostHash = await hashSecret(hostSecret);
    if (this.room !== null) throw new Error('room is already open');
    if (this.ending !== null || this.#isHalfEnded()) throw new Error('room is still ending');
    // Before any state change: if the Gateway cannot take the channel, open throws and nothing is left behind.
    await this.#gatewayCall(guildId, 'register', guildId, channelId);
    if (this.room !== null) throw new Error('room is already open');
    if (this.ending !== null || this.#isHalfEnded()) throw new Error('room is still ending');
    if (this.meta !== null) {
      // The last room in this channel ended: start over (deleteAll also drops the alarm).
      await this.ctx.storage.deleteAll();
      if (this.room !== null) throw new Error('room is already open');
    }
    this.meta = {
      code, guildId, channelId, hostUserId, hostHash, createdAt: now, lastActivityAt: now, checkedAt: now,
      endingAt: null, endedAt: null, endReason: null, lobby: listed, guildName: listed ? guildName : null,
    };
    this.tally = {};
    this.recent = [];
    this.announced = [];
    this.reactions = newReactionQueue(now);
    this.scores = newScoreBuffer();
    this.global = newGlobalState();
    this.summary = null;
    this.visibleImages = new Set();
    this.lobbyAt = null;
    this.lobbyDirty = true;
    this.room = this.#buildRoom(current);
    this.#save([...OPEN_PARTS, 'global']);
    // The alarm is stored together with the open room, before any D1 call: an object reset during
    // the lobby write must not leave an open room without an alarm. After the write it is set again
    // from the write's result (a heartbeat, or a refresh after a failure).
    await this.#scheduleAlarm(now);
    if (listed) {
      await this.#writeLobby(now);
      await this.#scheduleAlarm(now);
    }
    return { hostSecret };
  }

  async chatMessage({ messageId, guildId, channelId, authorId, name, content }) {
    // A message from another channel was routed here by mistake; it is not for this room.
    if (!this.#isOpen() || guildId !== this.meta.guildId || channelId !== this.meta.channelId) {
      return { statuses: [], ignored: 'not-open' };
    }
    if (this.recent.includes(messageId)) return { statuses: [], ignored: 'duplicate' };
    const now = Date.now();
    this.#remember(messageId);
    if (!this.chatLimiter.allow(authorId, now)) {
      // Remembered as well, so a replay after a gateway resume stays ignored.
      this.#save(['recent']);
      return { statuses: [], ignored: 'rate' };
    }

    const game = this.room.current;
    const { guesses, statuses, completed } = await handleChat(this.room, { authorId, name, content });
    let newPlayer = false;
    for (const { result } of guesses) {
      recordGuess(this.tally, result.game, authorId, name, result);
      recordPending(this.scores, result.game, authorId, name, result, now);
      if (result.status === 'correct' && notePlayer(this.global, authorId)) newPlayer = true;
    }
    enqueue(this.reactions, statuses.map((status) => ({ channelId, messageId, status })));
    const announce = completed && !this.announced.includes(game);
    if (announce) this.announced.push(game);
    this.meta.lastActivityAt = now;
    this.#save(newPlayer ? [...OPEN_PARTS, 'global'] : OPEN_PARTS);

    await this.#flushReactions(now);
    if (announce) {
      const { found, total } = guesses.findLast(({ result }) => result.status === 'correct').result;
      await getDiscord(this.env).postMessage(channelId, FINAL_STANDINGS + leaderboardText(game, this.tally, [found, total]));
    }
    await this.#scheduleAlarm(now);
    return { statuses, ignored: null };
  }

  /** A host command from a slash command; the same path as a host page's cmd. */
  async hostCommand(cmd) {
    return this.#runCommand(cmd);
  }

  /**
   * Whether this room may be listed in the public lobby; rooms stored before 3b have no flag (false).
   * Off also takes its row out, after a lobby write in progress, which would put it back.
   */
  async setLobby(on) {
    if (!this.#isOpen()) return;
    this.meta.lobby = on === true;
    this.#save(['meta']);
    if (this.meta.lobby) return;
    const { code } = this.meta;
    await this.lobbyWrite;
    await deleteLobbyRoom(this.env.DB, code);
  }

  async rotateHostSecret() {
    const hostSecret = newHostSecret();
    const hostHash = await hashSecret(hostSecret);
    if (!this.#isOpen()) throw new Error('room is not open');
    this.meta.hostHash = hostHash;
    this.#save(['meta']);
    for (const ws of this.#sockets(['host'])) await this.#drop(ws, BAD_HOST, 'host token replaced');
    return { hostSecret };
  }

  /**
   * Forget the scores of one game (or every game when game is null) that are not in D1 yet.
   * A batch already sent cannot be called back, so this returns only after any write in progress
   * has finished: a caller that deletes D1 rows afterwards also removes what that write added.
   */
  async dropPendingScores(game) {
    // Checked first: undefined or a misspelled key must never mean every game, as null does.
    if (game !== null && !gameByKey(game)) throw new Error(`unknown game: ${game}`);
    if (!this.#isOpen() && !this.#isHalfEnded()) return;
    // A write's failure is already logged and retried by its own caller; here it only has to be over.
    while (this.scoreWrite !== null) await this.scoreWrite;
    dropScores(this.scores, { game });
    this.#save(['scores']);
  }

  /**
   * Forget one player (/profile delete): their tally, their scores not in D1 yet (leaderboard rows
   * included), their place in the leaderboard part and their user ID as the host. A room that
   * qualified stays qualified (Ruling P-B29). Like dropPendingScores it returns only after any
   * write in progress has finished.
   * The live answers and the unlock list carry nicknames only and go when the room ends.
   */
  async forgetUser(userId) {
    // Checked first: a missing ID would reach dropFromTally and dropScores as "every player".
    if (typeof userId !== 'string' || userId.length === 0) throw new Error('forgetUser needs a user ID');
    while (this.scoreWrite !== null) await this.scoreWrite;
    // Checked after the wait: the room may have ended meanwhile, and an ended room keeps neither.
    if (!this.#isOpen() && !this.#isHalfEnded()) return;
    dropFromTally(this.tally, { userId });
    dropScores(this.scores, { userId });
    this.global.players = this.global.players.filter((id) => id !== userId);
    // credited and an ending room's endTally have the tally's shape.
    dropFromTally(this.global.credited, { userId });
    if (this.global.endTally !== undefined) dropFromTally(this.global.endTally, { userId });
    if (this.meta.hostUserId === userId) this.meta.hostUserId = '';
    this.#save(['meta', 'tally', 'scores', 'global']);
  }

  /**
   * Delete everything stored for an ended room (its server removed the bot). An open or half-ended
   * room is left alone and false returned; a channel that never had a room counts as erased.
   */
  async erase() {
    if (this.#isOpen() || this.#isHalfEnded()) return false;
    await this.ctx.storage.deleteAll();
    this.#load(); // nothing is stored now, so every field goes back to its initial value
    return true;
  }

  async end(reason) {
    if (this.ending !== null) return this.ending;
    if (this.meta?.endedAt != null) return { summary: this.summary };
    if (!this.#isOpen() && !this.#isHalfEnded()) throw new Error('room is not open');
    this.ending = this.#finish(reason)
      .catch((err) => this.#endFailed(err))
      .finally(() => {
        this.ending = null;
      });
    return this.ending;
  }

  // A failed end is tried again by the alarm, later after each failure: the runtime retries a
  // throwing alarm only six times, and an end called over RPC not at all. The failure count is
  // stored so the wait keeps growing in a new instance. The error goes on to the caller, which logs it.
  async #endFailed(err) {
    const failures = (this.meta.endFailures ?? 0) + 1;
    try {
      this.meta.endFailures = failures;
      this.#save(['meta']);
      await this.ctx.storage.setAlarm(Date.now() + endRetryDelay(failures));
    } catch (setErr) {
      throw new EndRetryNotSet(err, setErr);
    }
    throw err;
  }

  // An end started by the alarm. Its failure is logged and not thrown when #endFailed has set the
  // next try; otherwise it goes on to the runtime, which retries the alarm.
  async #endFromAlarm(reason) {
    try {
      await this.end(reason);
    } catch (err) {
      if (err instanceof EndRetryNotSet) throw err;
      console.error('[room] ending the room failed; it is tried again later', err.message);
    }
  }

  // A retry after a failure only redoes the lobby, score, D1 and storage steps; the announcement
  // runs once. The room leaves the lobby first, after a lobby write still in progress (it would put
  // the row back), and before closeRoom.
  async #finish(reason) {
    if (this.#isOpen()) await this.#announceEnd(reason);
    await this.lobbyWrite;
    await deleteLobbyRoom(this.env.DB, this.meta.code);
    await this.#writeLastScores();
    await closeRoom(this.env.DB, this.meta.code, this.meta.endingAt);
    await this.#gatewayCall(this.meta.guildId, 'unregister', this.meta.guildId, this.meta.channelId);
    await this.ctx.storage.deleteAll();
    // The ended record is kept for good (owner decision Q5), without the host's user ID or secret
    // hash (#announceEnd dropped them; a room that began ending before that change still has them).
    const { hostUserId: _hostUserId, hostHash: _hostHash, endFailures: _endFailures, ...kept } = this.meta;
    this.meta = { ...kept, endedAt: this.meta.endingAt };
    // deleteAll removed the stored ones; the scores are fully written.
    this.scores = newScoreBuffer();
    this.global = newGlobalState();
    saveRoom(this.ctx.storage.kv, { meta: this.meta, summary: this.summary });
    return { summary: this.summary };
  }

  // The end marker and summary are stored before anyone is told, and the room stops taking
  // answers, commands and viewers from here on. Only the scores and the leaderboard part stay until
  // #finish has written them; the last write's leaderboard rows come from a copy of the tally's
  // points without names (Ruling P-B11). The tally and the host's user ID and secret hash go now,
  // since an ending room takes no host commands.
  async #announceEnd(reason) {
    const summary = this.#summary();
    const { hostUserId: _hostUserId, hostHash: _hostHash, ...kept } = this.meta;
    this.meta = { ...kept, endingAt: Date.now(), endReason: reason };
    this.summary = summary;
    this.room = null;
    this.visibleImages = new Set();
    this.global.endTally = scoreCopy(this.tally);
    this.tally = {};
    this.recent = [];
    this.announced = [];
    this.reactions = null;
    // undefined deletes a stored part.
    saveRoom(this.ctx.storage.kv, {
      meta: this.meta,
      summary,
      scores: this.scores,
      global: this.global,
      room: undefined,
      tally: undefined,
      recent: undefined,
      announced: undefined,
      reactions: undefined,
    });
    this.#broadcast({ type: 'ended', summary });
    for (const ws of this.ctx.getWebSockets()) {
      this.released.add(ws.deserializeAttachment().id);
      closeSocket(ws, ROOM_GONE, 'room ended');
    }
    await this.#counterCall('dropRoom');
    const discord = getDiscord(this.env);
    for (const text of roomSummaryMessages(summary)) await discord.postMessage(this.meta.channelId, text);
  }

  info() {
    const open = this.#isOpen();
    let found = {};
    if (open) found = this.#foundCounts();
    else if (this.summary !== null) found = Object.fromEntries(this.summary.games.map((g) => [g.key, g.found]));
    return {
      code: this.meta?.code ?? null,
      current: open ? this.room.current : null,
      viewers: this.#sockets(['viewer']).length,
      open,
      // An end is under way or failed halfway; the room finishes it itself (alarm or end()).
      ending: this.#isHalfEnded(),
      found,
    };
  }

  /** Open connections per client key ('' for those without one), for the connection counter's sync. */
  connectionCounts() {
    const counts = {};
    for (const ws of this.#openSockets()) {
      const { key, role } = ws.deserializeAttachment();
      // Released when the room closed it, even though that close failed.
      if (role === 'closed') continue;
      counts[key ?? ''] = (counts[key ?? ''] ?? 0) + 1;
    }
    return counts;
  }

  canShowImage(code, gameKey, id) {
    return this.#isOpen() && this.meta.code === code && gameKey === 'festivals' && this.visibleImages.has(id);
  }

  devDiscordLog() {
    if (this.env.DEV_MODE !== '1') throw new Error('dev mode is off');
    const channelId = this.meta?.channelId;
    return devRecorder.calls.filter((call) => CHANNEL_METHODS.includes(call.method) && call.args[0] === channelId);
  }

  async alarm() {
    // The next try of an end that failed halfway, set by #endFailed.
    if (this.#isHalfEnded()) {
      await this.#endFromAlarm(this.meta.endReason);
      return;
    }
    if (!this.#isOpen()) return;
    const now = Date.now();
    if (now >= this.meta.createdAt + LIFETIME_MS) {
      await this.#endFromAlarm('lifetime');
    } else if (now >= this.meta.lastActivityAt + IDLE_MS) {
      await this.#endFromAlarm('idle');
    } else {
      this.#forgetGone(now);
      // Every timed-out socket is closed at once and their releases go out together: a slow
      // counter delays the rest of the alarm once, not once per socket, and closes no socket late.
      const timedOut = this.#helloDeadlines().filter(([, at]) => now >= at);
      const drops = timedOut.map(async ([ws]) => {
        // As 'closed' a socket whose close failed has no deadline left to bring the alarm back at
        // once, and what it still sends is dropped.
        ws.serializeAttachment({ ...ws.deserializeAttachment(), role: 'closed' });
        await this.#drop(ws, POLICY, 'hello timeout');
      });
      for (const result of await Promise.allSettled(drops)) {
        if (result.status === 'rejected') console.error('[room] closing a timed-out connection failed', result.reason?.message);
      }
      // Reactions first: a slow D1 write must not hold them back.
      await this.#flushReactions(now);
      if (now >= this.#checkedAt() + RECONCILE_MS) {
        await this.#check(now);
        // An orphaned room ended itself, and that end wrote its last scores.
        if (!this.#isOpen()) return;
      }
      const flushAt = nextFlushAt(this.scores);
      if (flushAt !== null && flushAt <= now) await this.#flushScores(now);
      if (this.#listed() && now >= this.#lobbyDueAt()) await this.#writeLobby(now);
      await this.#scheduleAlarm(now);
    }
  }

  // Why a new connection cannot join right now, as a close code and reason, or null.
  #refusal() {
    if (!this.#isOpen()) return [ROOM_GONE, 'room is not open'];
    if (this.#openSockets().length >= MAX_VIEWERS_PER_ROOM) return [ROOM_FULL, 'room is full'];
    return null;
  }

  // Ask the counter as well; null means the connection is counted and can be accepted.
  async #admit(key) {
    const refusal = this.#refusal();
    if (refusal !== null) return refusal;
    const verdict = await this.#counterCall('admit', key);
    if (verdict === 'site') return [ROOM_FULL, 'service is full'];
    if (verdict === 'ip') return [TOO_MANY, 'too many connections'];
    // The room may have ended or filled up in the meantime.
    const late = this.#refusal();
    if (late !== null && verdict === 'ok') await this.#counterCall('release', key);
    return late;
  }

  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const key = request.headers.get(CLIENT_HEADER);
    const refusal = await this.#admit(key);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    if (refusal !== null) {
      // The code and reason only, never the client key; the beta checklist counts these lines.
      console.log(`[room] refused a connection with ${refusal[0]} (${refusal[1]})`);
      server.accept();
      closeSocket(server, ...refusal);
    } else {
      const now = Date.now();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ role: 'pending', key, at: now, id: crypto.randomUUID() });
      await this.#scheduleAlarm(now);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    // A browser that does not answer its close frame can still send, and so can a socket whose
    // close failed ('closed'); those messages are dropped.
    if (ws.readyState !== WebSocket.OPEN) return undefined;
    const attachment = ws.deserializeAttachment();
    if (attachment.role === 'closed') return undefined;
    const limiter = attachment.role === 'host' ? this.hostMessageLimiter : this.messageLimiter;
    if (!limiter.allow(attachment.id, Date.now())) return this.#drop(ws, POLICY, 'too many messages');
    const msg = parseClientMessage(message);
    if (msg === null) return this.#drop(ws, POLICY, 'bad message');
    if (!this.#isOpen()) return this.#drop(ws, ROOM_GONE, 'room ended');
    if (attachment.role === 'pending') {
      if (msg.type !== 'hello') return this.#drop(ws, POLICY, 'hello first');
      return this.#hello(ws, msg);
    }
    if (msg.type === 'ping') return sendText(ws, PONG);
    if (msg.type === 'resync') return this.#resync(ws, attachment);
    if (msg.type === 'cmd') return this.#command(ws, attachment, msg);
    return this.#drop(ws, POLICY, 'hello was already sent');
  }

  async webSocketClose(ws) {
    // Answer the browser's close frame; this runtime does not do it by itself.
    if (ws.readyState !== WebSocket.CLOSED) closeSocket(ws, 1000, 'closed');
    await this.#release(ws);
    await this.#socketGone(ws);
  }

  async webSocketError(ws, error) {
    console.error('[room] socket error', error);
    await this.#release(ws);
    await this.#socketGone(ws);
  }

  async #hello(ws, msg) {
    if (msg.role === 'host' && !(await this.#isHostToken(msg.token))) {
      sendJson(ws, { type: 'error', message: 'bad host token' });
      return this.#drop(ws, BAD_HOST, 'bad host token');
    }
    if (!this.#isOpen()) return this.#drop(ws, ROOM_GONE, 'room ended');
    ws.serializeAttachment({ ...ws.deserializeAttachment(), role: msg.role, resyncAt: 0 });
    sendJson(ws, snapshotMessage(this.room, this.meta, Date.now()));
    if (msg.role === 'viewer') await this.#viewersChanged();
    return undefined;
  }

  #resync(ws, attachment) {
    const now = Date.now();
    if (now - attachment.resyncAt < RESYNC_MIN_MS) return;
    ws.serializeAttachment({ ...attachment, resyncAt: now });
    sendJson(ws, snapshotMessage(this.room, this.meta, now));
  }

  async #command(ws, attachment, msg) {
    if (attachment.role !== 'host') return this.#drop(ws, POLICY, 'viewers cannot send commands');
    if (!this.hostLimiter.allow('host', Date.now())) {
      return sendJson(ws, { type: 'error', id: msg.id, message: 'too many commands' });
    }
    try {
      const result = await this.#runCommand(msg);
      sendJson(ws, { type: 'result', id: msg.id, result });
    } catch (err) {
      console.error(`[room] host command ${msg.action} failed`, err);
      sendJson(ws, { type: 'error', id: msg.id, message: err.message });
    }
  }
}
