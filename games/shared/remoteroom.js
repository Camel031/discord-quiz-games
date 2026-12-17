import { applyEvent } from './snapshots.js';

// The browser side of a public room: one WebSocket to /ws/<code> on the worker. It keeps every
// game's snapshot current from the room's events, asks for a new snapshot after a gap, and
// reconnects by itself. The wire format is worker/protocol.js and worker/room.js.

const BACKOFF_MS = [1000, 2000, 4000, 8000];
const BACKOFF_MAX_MS = 10000;
const FULL_RETRY_MS = 30000;
const OPEN = 1;

// Byte for byte the PING of worker/room.js: the runtime answers it with PONG without waking the room.
const PING = '{"type":"ping"}';
const PING_EVERY_MS = 30000;
// No message of any kind for this long: the connection is taken as dead (a phone that slept).
const SILENCE_LIMIT_MS = 75000;

const CLOSE_ABNORMAL = 1006;
const CLOSE_FULL = 4001;
const CLOSE_BAD_HOST = 4003;
const CLOSE_GONE = 4004;
const CLOSE_TOO_MANY = 4029;

const STATUS = {
  connecting: ['連線中', ''],
  connected: ['已連線', 'on'],
  reconnecting: ['重新連線中…', 'off'],
  ended: ['房間已結束', 'off'],
  full: ['人數已滿，稍後自動重試', 'off'],
  tooMany: ['這個網路的連線數已達上限，稍後自動重試', 'off'],
  badHost: ['主持人網址已失效，改用觀眾模式', 'off'],
  demoted: ['已連線（觀眾模式）', 'on'], // connected again after the host link went stale
};
// The server drops a resync that follows the last one within 2 s (RESYNC_MIN_MS), so ask again later.
const RESYNC_RETRY_MS = 2500;

export function createRemoteRoom({
  code,
  token = null,
  origin = location.origin,
  WebSocketImpl = WebSocket,
  now = () => Date.now(),
  schedule = (fn, ms) => setTimeout(fn, ms),
  random = Math.random,
}) {
  const url = `${origin.replace(/^http/, 'ws')}/ws/${code}`;
  let hostToken = token;
  let role = token ? 'host' : 'viewer';
  let socket = null;
  let closed = false; // close() was called or the room is gone: never connect again
  let ended = false;
  let attempts = 0;
  let nextId = 1;
  let lastSeq = 0;
  let waitingForSnapshot = true; // events are ignored until a snapshot arrives
  let staleHost = false; // the host token was refused (4003): say so next to the viewer status
  let resyncRun = 0; // changes to cancel the pending resync retry
  let heartbeatRun = 0; // changes to cancel the pending ping and silence check
  let heardAt = 0; // when the current socket last brought a message
  let games = new Map(); // key -> snapshot
  let current = null;
  let serverTime = 0;
  let receivedAt = 0;
  let status = STATUS.connecting;
  const pending = new Map(); // command id -> { resolve, reject }
  const listeners = { event: new Set(), reload: new Set(), status: new Set(), ended: new Set() };

  function emit(name, ...args) {
    for (const listener of [...listeners[name]]) {
      try {
        listener(...args);
      } catch (err) {
        console.error(`[remoteroom] ${name} listener failed`, err);
      }
    }
  }

  function setStatus([text, kind]) {
    status = [text, kind];
    emit('status', text, kind);
  }

  function failPending(message) {
    for (const { reject } of pending.values()) reject(new Error(message));
    pending.clear();
  }

  function send(message) {
    if (socket && socket.readyState === OPEN) socket.send(JSON.stringify(message));
  }

  function onSnapshot(msg) {
    games = new Map(Object.entries(msg.games));
    current = msg.room.current;
    serverTime = msg.room.serverTime;
    receivedAt = now();
    lastSeq = msg.seq;
    waitingForSnapshot = false;
    attempts = 0;
    resyncRun += 1;
    setStatus(staleHost ? STATUS.demoted : STATUS.connected);
    emit('reload');
  }

  // Ask for a snapshot and keep asking until one arrives, the socket changes or the client closes.
  function requestResync() {
    resyncRun += 1;
    const run = resyncRun;
    send({ type: 'resync' });
    schedule(() => {
      if (run !== resyncRun || closed || !waitingForSnapshot) return;
      requestResync();
    }, RESYNC_RETRY_MS);
  }

  function onEvent(msg) {
    if (waitingForSnapshot || msg.seq <= lastSeq) return;
    if (msg.seq !== lastSeq + 1) {
      waitingForSnapshot = true;
      requestResync();
      return;
    }
    lastSeq = msg.seq;
    const before = games.get(msg.game);
    if (before) games.set(msg.game, applyEvent(before, msg));
    if (msg.kind === 'switch') current = msg.current ?? msg.game;
    emit('event', msg);
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'snapshot':
        return onSnapshot(msg);
      case 'event':
        return onEvent(msg);
      case 'result': {
        const entry = pending.get(msg.id);
        if (!entry) return undefined;
        pending.delete(msg.id);
        return entry.resolve(msg.result);
      }
      case 'error': {
        const entry = msg.id === undefined ? null : pending.get(msg.id);
        if (!entry) {
          console.error('[remoteroom] server error', msg.message);
          return undefined;
        }
        pending.delete(msg.id);
        return entry.reject(new Error(msg.message));
      }
      case 'ended':
        ended = true;
        closed = true;
        failPending('room ended');
        setStatus(STATUS.ended);
        return emit('ended', msg.summary);
      default:
        return undefined;
    }
  }

  // Each wait is spread over 0.5x to 1.5x, so the viewers of a room that restarted do not all
  // reconnect in the same instant.
  function retryIn(ms) {
    schedule(connect, ms * (0.5 + random()));
  }

  function stopHeartbeat() {
    heartbeatRun += 1;
  }

  // While ws is the open socket: ping every PING_EVERY_MS, and drop it after SILENCE_LIMIT_MS
  // without any message, through the same reconnect path as a lost connection.
  function startHeartbeat(ws) {
    stopHeartbeat();
    const run = heartbeatRun;
    const alive = () => run === heartbeatRun && socket === ws;
    heardAt = now();
    const ping = () => {
      if (!alive()) return;
      if (ws.readyState === OPEN) ws.send(PING);
      schedule(ping, PING_EVERY_MS);
    };
    const watch = () => {
      if (!alive()) return;
      const left = heardAt + SILENCE_LIMIT_MS - now();
      if (left > 0) {
        schedule(watch, left);
        return;
      }
      console.error('[remoteroom] no message for 75 s, reconnecting');
      // Detach first, which also ends this heartbeat: the dead socket's close event may come much
      // later, or never.
      socket = null;
      try {
        ws.close();
      } catch (err) {
        console.error('[remoteroom] closing a silent socket failed', err);
      }
      onClose(CLOSE_ABNORMAL);
    };
    schedule(ping, PING_EVERY_MS);
    schedule(watch, SILENCE_LIMIT_MS);
  }

  function onClose(code) {
    resyncRun += 1;
    failPending('connection lost');
    if (closed) {
      if (ended || code === CLOSE_GONE) setStatus(STATUS.ended);
      return;
    }
    if (code === CLOSE_GONE) {
      closed = true;
      setStatus(STATUS.ended);
    } else if (code === CLOSE_FULL) {
      setStatus(STATUS.full);
      retryIn(FULL_RETRY_MS);
    } else if (code === CLOSE_TOO_MANY) {
      setStatus(STATUS.tooMany);
      retryIn(FULL_RETRY_MS);
    } else if (code === CLOSE_BAD_HOST) {
      hostToken = null;
      role = 'viewer';
      staleHost = true;
      setStatus(STATUS.badHost);
      retryIn(0);
    } else {
      setStatus(STATUS.reconnecting);
      retryIn(BACKOFF_MS[attempts] ?? BACKOFF_MAX_MS);
      attempts += 1;
    }
  }

  function connect() {
    if (closed) return;
    resyncRun += 1;
    waitingForSnapshot = true;
    const ws = new WebSocketImpl(url);
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      send(hostToken ? { type: 'hello', role: 'host', token: hostToken } : { type: 'hello', role: 'viewer' });
      startHeartbeat(ws);
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      heardAt = now();
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        console.error('[remoteroom] bad message', err);
        return;
      }
      if (msg && typeof msg === 'object') onMessage(msg);
    };
    ws.onclose = (event) => {
      if (socket !== ws) return;
      socket = null;
      stopHeartbeat();
      onClose(event.code);
    };
  }

  const subscribeTo = (name) => (listener) => {
    listeners[name].add(listener);
    return () => listeners[name].delete(listener);
  };

  connect();

  return {
    get role() {
      return role;
    },
    get current() {
      return current;
    },
    has: (key) => games.has(key),
    // The snapshot's now is the server's clock estimated at this moment.
    snapshot(key) {
      const snap = games.get(key);
      return snap ? { ...snap, now: serverTime + (now() - receivedAt) } : null;
    },
    subscribe: subscribeTo('event'),
    onReload: subscribeTo('reload'),
    onEnded: subscribeTo('ended'),
    onStatus(listener) {
      listeners.status.add(listener);
      listener(status[0], status[1]);
      return () => listeners.status.delete(listener);
    },
    command(cmd) {
      if (role !== 'host') return Promise.reject(new Error('viewers cannot send commands'));
      if (!socket || socket.readyState !== OPEN) return Promise.reject(new Error('not connected'));
      const id = `c${nextId}`;
      nextId += 1;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ ...cmd, type: 'cmd', id });
      });
    },
    close() {
      closed = true;
      resyncRun += 1;
      stopHeartbeat();
      failPending('room client closed');
      if (socket) socket.close();
    },
  };
}
