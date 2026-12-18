import { gameByKey } from './games.js';
import { getGuildSettings, setGuildName } from './guilds.js';
import { LOBBY_CACHE_MS, LOBBY_STALE_MS } from './limits.js';

/** The public lobby: rooms of servers that turned /settings lobby on (lobby_rooms). */

/**
 * Write a listed room's row. row has the columns of lobby_rooms:
 * { code, guildId, guildName, game, found, total, viewers, createdAt, updatedAt }.
 */
export async function upsertLobbyRoom(db, row) {
  await db
    .prepare(
      'INSERT INTO lobby_rooms (code, guild_id, guild_name, game, found, total, viewers, created_at, updated_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO UPDATE SET guild_name = excluded.guild_name, '
        + 'game = excluded.game, found = excluded.found, total = excluded.total, viewers = excluded.viewers, '
        + 'updated_at = excluded.updated_at',
    )
    .bind(row.code, row.guildId, row.guildName, row.game, row.found, row.total, row.viewers, row.createdAt, row.updatedAt)
    .run();
}

/** Take one room out of the lobby. */
export async function deleteLobbyRoom(db, code) {
  await db.prepare('DELETE FROM lobby_rooms WHERE code = ?').bind(code).run();
}

/** Take every room of a server out of the lobby. */
export async function deleteLobbyRoomsOfGuild(db, guildId) {
  await db.prepare('DELETE FROM lobby_rooms WHERE guild_id = ?').bind(guildId).run();
}

/**
 * Delete the rows no list shows any more (updated_at older than LOBBY_STALE_MS; Ruling P-B30): rooms
 * whose end never reached the lobby. A room still open writes its row again at its next lobby write.
 */
export async function purgeStaleLobbyRooms(db, now) {
  await db.prepare('DELETE FROM lobby_rooms WHERE updated_at < ?').bind(now - LOBBY_STALE_MS).run();
}

/** True when the server is on the block list at all: also a block with no_start = 0 keeps it out of the lobby. */
export async function isLobbyBlocked(db, guildId) {
  const row = await db.prepare('SELECT 1 AS hit FROM blocked_guilds WHERE guild_id = ?').bind(guildId).first();
  return row !== null;
}

/**
 * How a new room of the server is opened: { lobby: true, guildName } when the server's lobby is on
 * and the server is not on the block list, otherwise {}. The name is read from Discord again and
 * stored when it changed; when Discord cannot be read the stored name is used.
 */
export async function lobbyListing(db, discord, guildId, now) {
  const { lobby, guildName } = await getGuildSettings(db, guildId);
  if (!lobby || (await isLobbyBlocked(db, guildId))) return {};
  let name = guildName;
  const result = await discord.getGuild(guildId);
  const fresh = result?.data?.name;
  if (result?.ok && typeof fresh === 'string' && fresh.length > 0) {
    name = fresh;
    if (fresh !== guildName) {
      try {
        await setGuildName(db, guildId, fresh, now);
      } catch (err) {
        console.error(`[lobby] storing the server name failed: ${err?.message ?? err}`);
      }
    }
  } else {
    console.error(`[lobby] could not read the server name (status ${result?.status ?? 'none'}); the stored one is used`);
  }
  if (typeof name !== 'string' || name.length === 0) {
    console.error('[lobby] the server has no stored name, so the room is not listed');
    return {};
  }
  return { lobby: true, guildName: name };
}

// Only servers whose lobby is on (a room that /settings lobby off could not reach keeps writing its
// row, Ruling P-B9), not on the block list, and rows written lately.
const LIST_SQL = `SELECT l.code, l.guild_name, l.game, l.found, l.total, l.viewers, l.created_at
  FROM lobby_rooms l JOIN guild_settings s ON s.guild_id = l.guild_id
  WHERE s.lobby = 1 AND l.updated_at >= ?
    AND NOT EXISTS (SELECT 1 FROM blocked_guilds b WHERE b.guild_id = l.guild_id)
  ORDER BY l.created_at DESC, l.code`;

/** The listed rooms, newest first: [{ code, guildName, game, found, total, viewers, createdAt }]. */
export async function listLobbyRooms(db, now) {
  const { results } = await db.prepare(LIST_SQL).bind(now - LOBBY_STALE_MS).all();
  return results.map((row) => ({
    code: row.code,
    guildName: row.guild_name,
    game: row.game,
    found: row.found,
    total: row.total,
    viewers: row.viewers,
    createdAt: row.created_at,
  }));
}

/**
 * The answer of /api/lobby: { rooms: [{ guildName, game, gameTitle, found, total, viewers, createdAt, url }] }.
 * It holds no Discord ID; url is the room's viewer page, /r/<code>.
 */
export async function lobbyData(db, now) {
  const rooms = await listLobbyRooms(db, now);
  return {
    rooms: rooms.map(({ code, guildName, game, found, total, viewers, createdAt }) => ({
      guildName,
      game,
      gameTitle: gameByKey(game)?.title ?? game,
      found,
      total,
      viewers,
      createdAt,
      url: `/r/${code}`,
    })),
  };
}

let cached = null;

/**
 * The same answer for LOBBY_CACHE_MS, so a busy page does not read D1 on every request. Only a
 * finished read is kept, never a promise: a read left unsettled by a request that went away must
 * not hold up the requests after it. A failed read is not kept.
 */
export async function cachedLobby(db, now) {
  if (cached !== null && now >= cached.at && now - cached.at < LOBBY_CACHE_MS) return cached.data;
  const data = await lobbyData(db, now);
  cached = { at: now, data };
  return data;
}

/** For tests. */
export function resetLobbyCache() {
  cached = null;
}
