import { PERMISSIONS } from './commands.js';

/** Per-server settings kept in D1 (guild_settings). */

export async function getGuildSettings(db, guildId) {
  const row = await db.prepare('SELECT host_role_id FROM guild_settings WHERE guild_id = ?').bind(guildId).first();
  return { hostRoleId: row?.host_role_id ?? null };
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
