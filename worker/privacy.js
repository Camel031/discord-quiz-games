import { shardOf } from './gatewaycore.js';
import { deleteGuildSettings, listSettingsGuildIds } from './guilds.js';
import { CLEANUP_GUILDS_PER_RUN, ROOM_ERASE_BATCH, SCORE_FLUSH_KEEP_MS } from './limits.js';
import { deleteLobbyRoomsOfGuild, purgeStaleLobbyRooms } from './lobby.js';
import { deleteProfileData } from './profiles.js';
import {
  clearHostUser,
  closeRoom,
  countGuildRooms,
  deleteRooms,
  listAllOpenRooms,
  listEndedRoomCodes,
  listOpenRooms,
  listRoomGuildIds,
  roomName,
} from './registry.js';
import { deleteGuildScores, deleteUserScores, listScoreGuildIds, purgeScoreFlushes } from './scores.js';

/** Deleting data: a player's on request, a server's when the bot leaves it, and the daily purge. */

// Discord IDs are snowflakes; anything else in D1 is test or dev data, which shardOf cannot place.
const SNOWFLAKE = /^\d+$/;

const roomStub = (env, guildId, channelId) => env.ROOM.getByName(roomName(guildId, channelId));
const errorText = (err) => err?.message ?? err;

/**
 * /profile delete: forget a player in every open room (unwritten scores, tally, host ID), then
 * delete their scores and take their ID out of every room record. The rooms go first and each
 * waits for a score write in progress, so a batch sent before the delete cannot bring the deleted
 * scores back. Every room is tried; if any failed, the error at the end says how many.
 */
export async function forgetUserEverywhere(env, userId) {
  // Before anything is touched: in a room a missing ID would mean every player.
  if (typeof userId !== 'string' || userId.length === 0) throw new Error('forgetting a player needs a user ID');
  const rooms = await listAllOpenRooms(env.DB);
  const results = await Promise.allSettled(
    rooms.map((room) => roomStub(env, room.guildId, room.channelId).forgetUser(userId)),
  );
  let failures = 0;
  for (const result of results) {
    if (result.status === 'fulfilled') continue;
    failures += 1;
    console.error(`[privacy] a room could not forget a player: ${errorText(result.reason)}`);
  }
  await deleteUserScores(env.DB, userId);
  await deleteProfileData(env.DB, userId);
  await clearHostUser(env.DB, userId);
  if (failures > 0) throw new Error(`${failures} of ${rooms.length} rooms could not forget the player`);
}

// End an open room of a removed server. Its unwritten scores are dropped first: they would be
// deleted anyway, and an end that fails here must not write them back when it is retried. A D1
// row with no room behind it (an open that failed halfway) is only closed, so it can be erased
// like any ended room.
async function endRemovedRoom(env, room) {
  const stub = roomStub(env, room.guildId, room.channelId);
  const info = await stub.info();
  if (info.code === room.code && (info.open || info.ending)) {
    await stub.dropPendingScores(null);
    await stub.end('removed');
  } else {
    await closeRoom(env.DB, room.code, Date.now());
  }
}

/**
 * Delete a server's data after the bot left it. Its open rooms end first, since their end writes
 * the last scores; then its scores and settings go, and up to batch ended rooms are erased, each
 * Room DO before its D1 rows. Whatever fails is logged and stays in D1, so the server is still
 * listed in rooms or scores and a later READY cleanup runs this again; every step can run twice.
 * The block lists stay: they are the owner's, not the server's.
 * Returns { erased, remaining }: room records deleted now and room records the server still has.
 */
export async function removeGuild(env, guildId, { batch = ROOM_ERASE_BATCH } = {}) {
  const db = env.DB;
  for (const room of await listOpenRooms(db, guildId)) {
    try {
      await endRemovedRoom(env, room);
    } catch (err) {
      console.error(`[privacy] a room of removed server ${guildId} could not end: ${errorText(err)}`);
    }
  }
  await deleteGuildScores(db, guildId);
  await deleteGuildSettings(db, guildId);
  await deleteLobbyRoomsOfGuild(db, guildId);

  // The ended rooms of a channel share its Room DO, which holds the last one; erase it once.
  const codesByChannel = new Map();
  for (const { code, channelId } of await listEndedRoomCodes(db, guildId, batch)) {
    codesByChannel.set(channelId, [...(codesByChannel.get(channelId) ?? []), code]);
  }
  const erased = [];
  for (const [channelId, codes] of codesByChannel) {
    try {
      // false: the channel has a room again or one still ending; its rows wait for the next run.
      if (await roomStub(env, guildId, channelId).erase()) erased.push(...codes);
    } catch (err) {
      console.error(`[privacy] a room of removed server ${guildId} could not be erased: ${errorText(err)}`);
    }
  }
  await deleteRooms(db, erased);
  return { erased: erased.length, remaining: await countGuildRooms(db, guildId) };
}

/**
 * The cleanup after a READY (Review Focus 3): remove the servers of this shard that have data but
 * are not in the READY list, at most limit of them; the rest wait for the next READY. Each run
 * starts at a random place in the sorted list and wraps around, so servers that fail or keep room
 * records every time cannot hold the others back for good. A list that is empty, or that misses
 * every server with a registered channel, looks like a fault on Discord's side, so nothing is
 * deleted then.
 * Returns { removed: guild IDs with no data left, remaining: servers still to remove (not reached,
 * failed or with room records left), skipped: null }, or { removed: [], skipped: the reason
 * nothing was looked at }.
 */
export async function cleanupGuilds(env, {
  shard, shardCount, presentIds, registeredGuildIds, limit = CLEANUP_GUILDS_PER_RUN, random = Math.random,
}) {
  if (presentIds.length === 0) return { removed: [], skipped: 'empty list' };
  const present = new Set(presentIds);
  if (registeredGuildIds.length > 0 && !registeredGuildIds.some((id) => present.has(id))) {
    return { removed: [], skipped: 'registered guilds missing' };
  }
  const lists = await Promise.all([listScoreGuildIds(env.DB), listSettingsGuildIds(env.DB), listRoomGuildIds(env.DB)]);
  const stored = [...new Set(lists.flat())].filter((id) => !present.has(id));
  const unplaced = stored.filter((id) => !SNOWFLAKE.test(id));
  if (unplaced.length > 0) console.log(`[privacy] cleanup skips guild IDs that are not snowflakes: ${unplaced.join(', ')}`);

  const mine = stored.filter((guildId) => SNOWFLAKE.test(guildId) && shardOf(guildId, shardCount) === shard).sort();
  const start = Math.floor(random() * mine.length);
  const order = [...mine.slice(start), ...mine.slice(0, start)];
  const removed = [];
  for (const guildId of order.slice(0, limit)) {
    try {
      const { remaining } = await removeGuild(env, guildId);
      if (remaining === 0) removed.push(guildId);
    } catch (err) {
      console.error(`[privacy] removing server ${guildId} failed: ${errorText(err)}`);
    }
  }
  return { removed, remaining: mine.length - removed.length, skipped: null };
}

/**
 * The daily Cron Trigger: old score flush markers and lobby rows that stopped updating go; ended
 * rooms are kept for good.
 */
export async function purgeExpired(db, now) {
  await purgeScoreFlushes(db, now - SCORE_FLUSH_KEEP_MS);
  await purgeStaleLobbyRooms(db, now);
}
