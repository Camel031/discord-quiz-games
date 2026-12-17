import { PERMISSIONS } from './commands.js';

/** Per-server settings kept in D1 (guild_settings). */

export async function getGuildSettings(db, guildId) {
  const row = await db
    .prepare('SELECT host_role_id, lobby, leaderboard, guild_name FROM guild_settings WHERE guild_id = ?')
    .bind(guildId)
    .first();
  return {
    hostRoleId: row?.host_role_id ?? null,
    lobby: row?.lobby === 1,
    leaderboard: row?.leaderboard === 1,
    guildName: row?.guild_name ?? null,
  };
}

/** Turn the lobby on or off; a guildName of undefined keeps the stored name. */
export async function setLobbySetting(db, guildId, on, guildName, now) {
  await db
    .prepare(
      'INSERT INTO guild_settings (guild_id, lobby, guild_name, updated_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT (guild_id) DO UPDATE SET lobby = excluded.lobby, ' +
        'guild_name = COALESCE(excluded.guild_name, guild_settings.guild_name), updated_at = excluded.updated_at',
    )
    .bind(guildId, on ? 1 : 0, guildName ?? null, now)
    .run();
}

export async function setLeaderboard(db, guildId, on, now) {
  await db
    .prepare(
      'INSERT INTO guild_settings (guild_id, leaderboard, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT (guild_id) DO UPDATE SET leaderboard = excluded.leaderboard, updated_at = excluded.updated_at',
    )
    .bind(guildId, on ? 1 : 0, now)
    .run();
}

/** Keep the server's name up to date for the lobby. */
export async function setGuildName(db, guildId, guildName, now) {
  await db
    .prepare(
      'INSERT INTO guild_settings (guild_id, guild_name, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT (guild_id) DO UPDATE SET guild_name = excluded.guild_name, updated_at = excluded.updated_at',
    )
    .bind(guildId, guildName, now)
    .run();
}

/** Set the role that may host; a null roleId clears it. */
export async function setHostRole(db, guildId, roleId, now) {
  await db
    .prepare(
      'INSERT INTO guild_settings (guild_id, host_role_id, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT (guild_id) DO UPDATE SET host_role_id = excluded.host_role_id, updated_at = excluded.updated_at',
    )
    .bind(guildId, roleId, now)
    .run();
}

export async function deleteGuildSettings(db, guildId) {
  await db.prepare('DELETE FROM guild_settings WHERE guild_id = ?').bind(guildId).run();
}

/** Every server that has settings. */
export async function listSettingsGuildIds(db) {
  const { results } = await db.prepare('SELECT guild_id FROM guild_settings').all();
  return results.map((row) => row.guild_id);
}

const hasBit = (bits, flag) => (bits & flag) === flag;

/**
 * Whether a member may host: Manage Channels, Administrator, or the server's host role. The
 * @everyone role has the server's ID and is never listed in a member's roles, so as the host role
 * it lets every member host (Ruling F-2).
 */
export function canHost({ memberBits, memberRoles, hostRoleId, guildId }) {
  if (hasBit(memberBits, PERMISSIONS.MANAGE_CHANNELS) || hasBit(memberBits, PERMISSIONS.ADMINISTRATOR)) return true;
  if (hostRoleId === null) return false;
  return hostRoleId === guildId || memberRoles.includes(hostRoleId);
}
