import { GAME_KEYS } from './games.js';
import { CLIENT_MESSAGE_MAX_CHARS } from './limits.js';

/** Commands a host page may send; the same names as LocalRoom.command actions. */
export const HOST_ACTIONS = Object.freeze(['switch', 'start', 'finish', 'reveal', 'restart', 'hint', 'guess']);

const CMD_FIELDS = ['game', 'item', 'text'];

function parseHello(data) {
  if (data.token !== undefined && typeof data.token !== 'string') return null;
  if (data.role === 'viewer') return { type: 'hello', role: 'viewer' };
  if (data.role !== 'host') return null;
  return data.token === undefined ? { type: 'hello', role: 'host' } : { type: 'hello', role: 'host', token: data.token };
}

function parseCmd(data) {
  if (typeof data.id !== 'string' || !HOST_ACTIONS.includes(data.action)) return null;
  const cmd = { type: 'cmd', id: data.id, action: data.action };
  for (const field of CMD_FIELDS) {
    if (data[field] === undefined) continue;
    if (typeof data[field] !== 'string') return null;
    cmd[field] = data[field];
  }
  return cmd;
}

/**
 * Parse one text frame from a browser. Returns the message with only its known fields, or
 * null when it is not JSON, too long, of an unknown type or action, or has a field of the
 * wrong type.
 */
export function parseClientMessage(text) {
  if (typeof text !== 'string' || text.length > CLIENT_MESSAGE_MAX_CHARS) return null;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  switch (data.type) {
    case 'hello':
      return parseHello(data);
    case 'ping':
      return { type: 'ping' };
    case 'resync':
      return { type: 'resync' };
    case 'cmd':
      return parseCmd(data);
    default:
      return null;
  }
}

/** The full state a connection gets after hello or resync: the room and every game's snapshot. */
export function snapshotMessage(room, meta, now) {
  return {
    type: 'snapshot',
    seq: room.seq,
    room: { code: meta.code, current: room.current, games: [...GAME_KEYS], ended: false, serverTime: now },
    games: Object.fromEntries(GAME_KEYS.map((key) => [key, room.snapshot(key)])),
  };
}
