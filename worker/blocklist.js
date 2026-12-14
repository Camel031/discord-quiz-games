/** The block lists: /start and the host commands read them, the owner's admin page edits them. */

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

/**
 * Both lists, newest block first: { guilds: [{ guildId, noStart, reason, createdAt }],
 * users: [{ userId, reason, createdAt }] }.
 */
export async function listBlocklist(db) {
  const [guilds, users] = await db.batch([
    db.prepare('SELECT guild_id, no_start, reason, created_at FROM blocked_guilds ORDER BY created_at DESC, guild_id'),
    db.prepare('SELECT user_id, reason, created_at FROM blocked_users ORDER BY created_at DESC, user_id'),
  ]);
  return {
    guilds: guilds.results.map((row) => ({
      guildId: row.guild_id,
      noStart: row.no_start === 1,
      reason: row.reason,
      createdAt: row.created_at,
    })),
    users: users.results.map((row) => ({ userId: row.user_id, reason: row.reason, createdAt: row.created_at })),
  };
}

/** Block a server, or change its block; created_at stays the time of the first block. */
export async function blockGuild(db, guildId, { noStart, reason }, now) {
  await db
    .prepare(
      'INSERT INTO blocked_guilds (guild_id, no_start, reason, created_at) VALUES (?, ?, ?, ?) '
        + 'ON CONFLICT (guild_id) DO UPDATE SET no_start = excluded.no_start, reason = excluded.reason',
    )
    .bind(guildId, noStart ? 1 : 0, reason, now)
    .run();
}

export async function unblockGuild(db, guildId) {
  await db.prepare('DELETE FROM blocked_guilds WHERE guild_id = ?').bind(guildId).run();
}

/** Block a user, or change the reason; created_at stays the time of the first block. */
export async function blockUser(db, userId, reason, now) {
  await db
    .prepare(
      'INSERT INTO blocked_users (user_id, reason, created_at) VALUES (?, ?, ?) '
        + 'ON CONFLICT (user_id) DO UPDATE SET reason = excluded.reason',
    )
    .bind(userId, reason, now)
    .run();
}

export async function unblockUser(db, userId) {
  await db.prepare('DELETE FROM blocked_users WHERE user_id = ?').bind(userId).run();
}
