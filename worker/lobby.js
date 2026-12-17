/** The public lobby: rooms of servers that turned /settings lobby on (lobby_rooms). */

/** Take every room of a server out of the lobby. */
export async function deleteLobbyRoomsOfGuild(db, guildId) {
  await db.prepare('DELETE FROM lobby_rooms WHERE guild_id = ?').bind(guildId).run();
}
