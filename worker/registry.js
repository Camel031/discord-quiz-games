import { MAX_ROOMS_PER_GUILD, MAX_ROOMS_TOTAL, ROOM_CODE_LENGTH } from './limits.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
// Largest multiple of 36 that fits in a byte; bytes at or above it are redrawn to avoid bias.
const BYTE_LIMIT = 252;
const INSERT_ATTEMPTS = 5;
// D1 takes at most 100 bound parameters per statement, so room codes are deleted this many at a time.
export const CODES_PER_DELETE = 90;

/** Name of the Room DO for one channel. */
export function roomName(guildId, channelId) {
  return `${guildId}:${channelId}`;
}

export function newRoomCode() {
  let code = '';
  const buf = new Uint8Array(32);
  while (code.length < ROOM_CODE_LENGTH) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b >= BYTE_LIMIT) continue;
      code += ALPHABET[b % ALPHABET.length];
      if (code.length === ROOM_CODE_LENGTH) break;
    }
  }
  return code;
}

export function newHostSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashSecret(secret) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toRoom(row) {
  if (!row) return null;
  return {
    code: row.code,
    guildId: row.guild_id,
    channelId: row.channel_id,
    hostUserId: row.host_user_id,
    createdAt: row.created_at,
  };
}

const COLUMNS = 'code, guild_id, channel_id, host_user_id, created_at';

export async function findOpenRoom(db, code) {
  const row = await db
    .prepare(`SELECT ${COLUMNS} FROM rooms WHERE code = ? AND ended_at IS NULL`)
    .bind(code)
    .first();
  return toRoom(row);
}

export async function findOpenRoomInChannel(db, guildId, channelId) {
  const row = await db
    .prepare(`SELECT ${COLUMNS} FROM rooms WHERE guild_id = ? AND channel_id = ? AND ended_at IS NULL`)
    .bind(guildId, channelId)
    .first();
  return toRoom(row);
}

export async function listOpenRooms(db, guildId) {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM rooms WHERE guild_id = ? AND ended_at IS NULL ORDER BY created_at`)
    .bind(guildId)
    .all();
  return results.map(toRoom);
}

/**
 * Every open room of every server, oldest first. Not cut at MAX_ROOMS_TOTAL: starts at the same
 * moment can pass that limit, and a room left out would keep a deleted player's data.
 */
export async function listAllOpenRooms(db) {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM rooms WHERE ended_at IS NULL ORDER BY created_at`)
    .all();
  return results.map(toRoom);
}

export async function closeRoom(db, code, now) {
  await db.prepare('UPDATE rooms SET ended_at = ? WHERE code = ? AND ended_at IS NULL').bind(now, code).run();
}

/** Take a user's ID out of every room record, open or ended (/profile delete). */
export async function clearHostUser(db, userId) {
  await db.prepare("UPDATE rooms SET host_user_id = '' WHERE host_user_id = ?").bind(userId).run();
}

/** Up to limit ended rooms of a server, oldest end first, as [{ code, channelId }]. */
export async function listEndedRoomCodes(db, guildId, limit) {
  const { results } = await db
    .prepare('SELECT code, channel_id FROM rooms WHERE guild_id = ? AND ended_at IS NOT NULL ORDER BY ended_at, code LIMIT ?')
    .bind(guildId, limit)
    .all();
  return results.map((row) => ({ code: row.code, channelId: row.channel_id }));
}

/** How many room records, open or ended, a server still has. */
export async function countGuildRooms(db, guildId) {
  return db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE guild_id = ?').bind(guildId).first('n');
}

export async function deleteRooms(db, codes) {
  const statements = [];
  for (let i = 0; i < codes.length; i += CODES_PER_DELETE) {
    const chunk = codes.slice(i, i + CODES_PER_DELETE);
    statements.push(db.prepare(`DELETE FROM rooms WHERE code IN (${chunk.map(() => '?').join(', ')})`).bind(...chunk));
  }
  if (statements.length > 0) await db.batch(statements);
}

/** Every server that has a room record, open or ended. */
export async function listRoomGuildIds(db) {
  const { results } = await db.prepare('SELECT DISTINCT guild_id FROM rooms').all();
  return results.map((row) => row.guild_id);
}

/**
 * One page of every room record, open or ended, newest first: { rooms, next }. before and next are
 * positions { createdAt, code } (null for the first page and after the last one). Rooms opened in
 * the same millisecond are told apart by their code, so a page boundary between them skips none.
 */
export async function listRoomHistory(db, { before = null, limit }) {
  const select = `SELECT ${COLUMNS}, ended_at FROM rooms`;
  const order = 'ORDER BY created_at DESC, code DESC LIMIT ?';
  // One row more than a page tells whether another page follows.
  const statement = before === null
    ? db.prepare(`${select} ${order}`).bind(limit + 1)
    : db
      .prepare(`${select} WHERE created_at < ? OR (created_at = ? AND code < ?) ${order}`)
      .bind(before.createdAt, before.createdAt, before.code, limit + 1);
  const { results } = await statement.all();
  const rooms = results.slice(0, limit).map((row) => ({ ...toRoom(row), endedAt: row.ended_at }));
  const last = rooms.at(-1);
  return { rooms, next: results.length > limit ? { createdAt: last.createdAt, code: last.code } : null };
}

/** How many rooms, open or ended, were opened at or after since. */
export async function countRoomsSince(db, since) {
  return db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE created_at >= ?').bind(since).first('n');
}

/**
 * Open a room for a channel. Returns { code }, { existing: code } when the channel
 * already has an open room, or { full: 'guild' | 'total' } when a limit is reached.
 */
export async function openRoom(db, { guildId, channelId, hostUserId, now }) {
  const already = await findOpenRoomInChannel(db, guildId, channelId);
  if (already) return { existing: already.code };

  const guildCount = await db
    .prepare('SELECT COUNT(*) AS n FROM rooms WHERE guild_id = ? AND ended_at IS NULL')
    .bind(guildId)
    .first('n');
  if (guildCount >= MAX_ROOMS_PER_GUILD) return { full: 'guild' };
  const total = await db.prepare('SELECT COUNT(*) AS n FROM rooms WHERE ended_at IS NULL').first('n');
  if (total >= MAX_ROOMS_TOTAL) return { full: 'total' };

  for (let attempt = 0; attempt < INSERT_ATTEMPTS; attempt++) {
    const code = newRoomCode();
    try {
      await db
        .prepare(`INSERT INTO rooms (${COLUMNS}) VALUES (?, ?, ?, ?, ?)`)
        .bind(code, guildId, channelId, hostUserId, now)
        .run();
      return { code };
    } catch (err) {
      // Either rooms_open_channel fired (another start won the race) or the code collided.
      // A winner with this very code means the insert went through and only its reply failed.
      const winner = await findOpenRoomInChannel(db, guildId, channelId);
      if (winner) return winner.code === code ? { code } : { existing: winner.code };
      if (attempt === INSERT_ATTEMPTS - 1) throw err;
    }
  }
  throw new Error('unreachable');
}
