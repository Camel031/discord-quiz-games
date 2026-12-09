import { MAX_ROOMS_PER_GUILD, MAX_ROOMS_TOTAL, ROOM_CODE_LENGTH } from './limits.js';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
// Largest multiple of 36 that fits in a byte; bytes at or above it are redrawn to avoid bias.
const BYTE_LIMIT = 252;
const INSERT_ATTEMPTS = 5;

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

export async function closeRoom(db, code, now) {
  await db.prepare('UPDATE rooms SET ended_at = ? WHERE code = ? AND ended_at IS NULL').bind(now, code).run();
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
