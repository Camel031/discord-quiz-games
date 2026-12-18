import { PERMISSIONS } from './commands.js';
import { getGuildSettings, setHostRole, setLeaderboard, setLobbySetting } from './guilds.js';
import { deleteLobbyRoomsOfGuild } from './lobby.js';
import { forgetUserEverywhere } from './privacy.js';
import { setProfile } from './profiles.js';
import { listOpenRooms, roomName } from './registry.js';

const MESSAGE = 4;
const EPHEMERAL = 64;
const NO_MENTIONS = { parse: [] };
const SUBCOMMAND = 1;

export const NEED_MANAGE_SETTINGS = 'Only members with Manage Server permission can change the settings.';
const FAILED = 'Something went wrong. Please try again.';
const CLEARED = 'Host role cleared. Members with Manage Channels can host.';
const NO_HOST_ROLE = 'Host role: none (members with Manage Channels can host)';
const PROFILE_DELETED = 'Your quiz scores in every server were deleted.';
const PROFILE_NOT_DELETED = 'Some of your data could not be deleted. Please try again later.';

const NAME_UNREADABLE = "Could not read this server's name. Please try again.";
const LOBBY_OFF = 'Rooms in this server are no longer listed in the lobby.';
const LOBBY_LINGERS = 'A running room may stay listed for a few minutes.';
const LEADERBOARD_ON =
  'Scores from this server now count toward the cross-server leaderboard, for players who chose /profile public.';
const LEADERBOARD_OFF = 'Scores from this server no longer count toward the cross-server leaderboard.';
const PROFILE_PRIVATE = 'Your name is hidden from the cross-server leaderboard.';

const reply = (content) =>
  Response.json({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS } });

const canChangeSettings = (memberBits) =>
  [PERMISSIONS.MANAGE_GUILD, PERMISSIONS.ADMINISTRATOR].some((flag) => (memberBits & flag) === flag);

/**
 * /settings answers within the interaction itself: a few D1 queries, one Discord read (lobby on) and
 * a call to each open room (lobby off) stay below the 3 second limit.
 */
export async function settingsCommand({ env, discord, interaction, memberBits, origin }) {
  if (!canChangeSettings(memberBits)) return reply(NEED_MANAGE_SETTINGS);
  const { guild_id: guildId } = interaction;
  const sub = interaction.data.options?.find((o) => o.type === SUBCOMMAND);
  try {
    if (sub?.name === 'lobby') {
      const enabled = sub.options?.find((o) => o.name === 'enabled')?.value === true;
      return reply(enabled ? await lobbyOn({ env, discord, guildId, origin }) : await lobbyOff(env, guildId));
    }
    if (sub?.name === 'leaderboard') {
      const enabled = sub.options?.find((o) => o.name === 'enabled')?.value === true;
      await setLeaderboard(env.DB, guildId, enabled, Date.now());
      return reply(enabled ? LEADERBOARD_ON : LEADERBOARD_OFF);
    }
    if (sub?.name === 'host-role') {
      const roleId = sub.options?.find((o) => o.name === 'role')?.value ?? null;
      await setHostRole(env.DB, guildId, roleId, Date.now());
      return reply(
        roleId === null
          ? CLEARED
          : `Host role set to <@&${roleId}>. Members with this role or Manage Channels can host.`,
      );
    }
    const { hostRoleId, lobby, leaderboard } = await getGuildSettings(env.DB, guildId);
    return reply(
      [
        hostRoleId === null ? NO_HOST_ROLE : `Host role: <@&${hostRoleId}>`,
        `Lobby: ${lobby ? 'on' : 'off'}`,
        `Cross-server leaderboard: ${leaderboard ? 'on' : 'off'}`,
      ].join('\n'),
    );
  } catch (err) {
    console.error(`settings failed: ${err?.message ?? err}`);
    return reply(FAILED);
  }
}

async function lobbyOn({ env, discord, guildId, origin }) {
  const result = await discord.getGuild(guildId);
  const name = result?.data?.name;
  if (!result?.ok || typeof name !== 'string' || name.length === 0) {
    console.error(`settings lobby could not read the server name (status ${result?.status ?? 'none'})`);
    return NAME_UNREADABLE;
  }
  await setLobbySetting(env.DB, guildId, true, name, Date.now());
  return `Rooms opened from now on are listed in the public lobby at ${origin}/lobby/. Players' nicknames will be shown there.`;
}

// The setting and the lobby rows go first. The lobby lists only servers whose lobby is on
// (listLobbyRooms, Ruling P-B9), so a room that cannot be told stays unlisted, also after it
// writes its row again; each room that fails is logged and the reply says it may linger.
async function lobbyOff(env, guildId) {
  await setLobbySetting(env.DB, guildId, false, undefined, Date.now());
  await deleteLobbyRoomsOfGuild(env.DB, guildId);
  const rooms = await listOpenRooms(env.DB, guildId);
  const results = await Promise.allSettled(
    rooms.map((room) => env.ROOM.getByName(roomName(room.guildId, room.channelId)).setLobby(false)),
  );
  let failed = false;
  for (const result of results) {
    if (result.status === 'fulfilled') continue;
    failed = true;
    console.error(`settings lobby off: a room could not be unlisted: ${result.reason?.message ?? result.reason}`);
  }
  return failed ? `${LOBBY_OFF} ${LOBBY_LINGERS}` : LOBBY_OFF;
}

/**
 * /profile public and /profile private answer within the interaction (one D1 write). Like delete they
 * work in a direct message, where the interaction has user instead of member.
 */
export async function profileVisibilityCommand({ env, interaction, isPublic }) {
  const user = interaction.member?.user ?? interaction.user;
  const userId = user?.id;
  if (typeof userId !== 'string' || userId.length === 0) {
    console.error('profile visibility failed: the interaction has no user ID');
    return reply(FAILED);
  }
  const displayName = user.global_name || user.username || '';
  if (isPublic && displayName === '') {
    console.error('profile public failed: the interaction has no name');
    return reply(FAILED);
  }
  try {
    // A private profile keeps no name (Ruling P-B22); public stores the current one again.
    await setProfile(env.DB, userId, { isPublic, displayName: isPublic ? displayName : '' }, Date.now());
  } catch (err) {
    console.error(`profile visibility failed: ${err?.message ?? err}`);
    return reply(FAILED);
  }
  return reply(
    isPublic
      ? `You will appear on the cross-server leaderboard as ${displayName}. Use /profile private to hide your name.`
      : PROFILE_PRIVATE,
  );
}

/**
 * /profile delete, after the deferred ephemeral reply: delete the caller's data everywhere. It also
 * works in a direct message with the bot, where the interaction has user instead of member.
 */
export async function profileCommand({ env, discord, interaction }) {
  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  if (typeof userId !== 'string' || userId.length === 0) {
    console.error('profile delete failed: the interaction has no user ID');
    await discord.editOriginal(interaction.token, { content: PROFILE_NOT_DELETED });
    return;
  }
  let content = PROFILE_DELETED;
  try {
    await forgetUserEverywhere(env, userId);
  } catch (err) {
    console.error(`profile delete failed: ${err?.message ?? err}`);
    content = PROFILE_NOT_DELETED;
  }
  await discord.editOriginal(interaction.token, { content });
}
