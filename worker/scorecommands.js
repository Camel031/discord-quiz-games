import { PERMISSIONS } from './commands.js';
import { gameByKey } from './games.js';
import { RANK_SIZE } from './limits.js';
import { findOpenRoomInChannel, listOpenRooms, roomName } from './registry.js';
import { resetScores, topAllScores, topRepeatScores, topScores } from './scores.js';
import { GAME_LABELS, allGamesLeaderboardText, leaderboardFromRows } from './texts.js';

const ALL = 'all';
const UNKNOWN_GAME = 'Unknown game.';
const ROOM_MAY_ADD = ' A running room may still add a few points from before the reset.';

export const NEED_MANAGE_SERVER = 'Only members with Manage Server permission can reset scores.';

/** Whether a member with these permission bits (a BigInt) may reset the server's scores. */
export function canReset(memberBits) {
  return [PERMISSIONS.MANAGE_GUILD, PERMISSIONS.ADMINISTRATOR].some((flag) => (memberBits & flag) === flag);
}

const gameOptionValue = (interaction) => interaction.data.options?.find((o) => o.name === 'game')?.value;
const roomStub = (env, guildId, channelId) => env.ROOM.getByName(roomName(guildId, channelId));

/** The game a /rank without an option shows: the open room's game in this channel, else 'all'. */
async function defaultRankGame(env, guildId, channelId) {
  const room = await findOpenRoomInChannel(env.DB, guildId, channelId);
  if (!room) return ALL;
  const { current } = await roomStub(env, guildId, channelId).info();
  return gameByKey(current) ? current : ALL;
}

export async function rankCommand({ env, discord, interaction }) {
  const { guild_id: guildId, channel_id: channelId, token } = interaction;
  const edit = (content) => discord.editOriginal(token, { content });
  const game = gameOptionValue(interaction) ?? (await defaultRankGame(env, guildId, channelId));

  if (game === ALL) return edit(allGamesLeaderboardText(await topAllScores(env.DB, guildId, RANK_SIZE)));
  if (!gameByKey(game)) return edit(UNKNOWN_GAME);
  const [top, repeats] = await Promise.all([
    topScores(env.DB, guildId, game, RANK_SIZE),
    topRepeatScores(env.DB, guildId, game, RANK_SIZE),
  ]);
  return edit(leaderboardFromRows(game, top, repeats));
}

export async function resetCommand({ env, discord, interaction }) {
  const { guild_id: guildId, token } = interaction;
  const edit = (content) => discord.editOriginal(token, { content });
  const game = gameOptionValue(interaction);
  if (game !== ALL && !gameByKey(game)) return edit(UNKNOWN_GAME);

  // Clear the rooms' unwritten scores first (each waits for a write in progress), then delete the
  // rows: a batch sent before the delete would otherwise bring the deleted scores back.
  const target = game === ALL ? null : game;
  const rooms = await listOpenRooms(env.DB, guildId);
  const dropped = await Promise.allSettled(
    rooms.map((room) => roomStub(env, room.guildId, room.channelId).dropPendingScores(target)),
  );
  let stale = false;
  for (const result of dropped) {
    if (result.status === 'fulfilled') continue;
    stale = true;
    console.error(`reset could not clear a room's pending scores: ${result.reason?.message ?? result.reason}`);
  }
  await resetScores(env.DB, guildId, target);

  const label = target === null ? 'every game' : GAME_LABELS[target] ?? target;
  return edit(`Scores for ${label} have been reset.${stale ? ROOM_MAY_ADD : ''}`);
}
