/** Read side of the block lists; the owner's admin page maintains the rows. */

/** True when the server may not open rooms (a blocked_guilds row with no_start = 1). */
export async function isStartBlocked(db, guildId) {
  const row = await db.prepare('SELECT 1 AS hit FROM blocked_guilds WHERE guild_id = ? AND no_start = 1').bind(guildId).first();
  return row !== null;
}

/** True when the user may neither open nor host rooms. */
export async function isUserBlocked(db, userId) {
  const row = await db.prepare('SELECT 1 AS hit FROM blocked_users WHERE user_id = ?').bind(userId).first();
  return row !== null;
}