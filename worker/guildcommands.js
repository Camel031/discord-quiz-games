import { PERMISSIONS } from './commands.js';
import { getGuildSettings, setHostRole } from './guilds.js';
import { forgetUserEverywhere } from './privacy.js';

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

const reply = (content) =>
  Response.json({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS } });

const canChangeSettings = (memberBits) =>
  [PERMISSIONS.MANAGE_GUILD, PERMISSIONS.ADMINISTRATOR].some((flag) => (memberBits & flag) === flag);

/** /settings answers within the interaction itself: a single D1 query is far below the 3 second limit. */
export async function settingsCommand({ env, interaction, memberBits }) {
  if (!canChangeSettings(memberBits)) return reply(NEED_MANAGE_SETTINGS);
  const { guild_id: guildId } = interaction;
  const sub = interaction.data.options?.find((o) => o.type === SUBCOMMAND);
  try {
    if (sub?.name === 'host-role') {
      const roleId = sub.options?.find((o) => o.name === 'role')?.value ?? null;
      await setHostRole(env.DB, guildId, roleId, Date.now());
      return reply(
        roleId === null
          ? CLEARED
          : `Host role set to <@&${roleId}>. Members with this role or Manage Channels can host.`,
      );
    }
    const { hostRoleId } = await getGuildSettings(env.DB, guildId);
    return reply(hostRoleId === null ? NO_HOST_ROLE : `Host role: <@&${hostRoleId}>`);
  } catch (err) {
    console.error(`settings failed: ${err?.message ?? err}`);
    return reply(FAILED);
  }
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
