import { PERMISSIONS, REQUIRED_BOT_PERMISSIONS } from './commands.js';
import { isStartBlocked, isUserBlocked } from './blocklist.js';
import { getDiscord } from './discord.js';
import { GAMES, gameByKey } from './games.js';
import { canHost, getGuildSettings } from './guilds.js';
import { profileCommand, profileVisibilityCommand, settingsCommand } from './guildcommands.js';
import { ORPHAN_GRACE_MS } from './limits.js';
import { lobbyListing } from './lobby.js';
import { closeRoom, findOpenRoom, findOpenRoomInChannel, listOpenRooms, openRoom, roomName } from './registry.js';
import { NEED_MANAGE_SERVER, canReset, rankCommand, resetCommand } from './scorecommands.js';
import { verifyDiscordRequest } from './verify.js';
import { visibleRooms } from './visibility.js';

const PONG = 1;
const MESSAGE = 4;
const DEFERRED = 5;
const EPHEMERAL = 64;
const NO_MENTIONS = { parse: [] };

const NEED_SERVER = 'Use this command in a server channel.';
const NEED_MANAGE = 'You need the Manage Channels permission or the host role to host here.';
const USER_BLOCKED = 'You cannot host quiz rooms.';
const GUILD_BLOCKED = 'This server cannot open quiz rooms.';
const NO_ROOM = 'There is no room in this channel.';
const FAILED = 'Something went wrong. Please try again.';
// The last line of the opening post of a room listed in the public lobby (design 5.3 and section 12).
const LOBBY_NOTE = 'This room is listed in the public lobby, so your nickname will appear on a public web page.';

const reply = (content) =>
  Response.json({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS } });
const deferred = () => Response.json({ type: DEFERRED, data: { flags: EPHEMERAL, allowed_mentions: NO_MENTIONS } });
// The score commands answer the whole channel, so their deferred reply is not ephemeral.
const deferredPublic = () => Response.json({ type: DEFERRED, data: { allowed_mentions: NO_MENTIONS } });

function parseBits(value) {
  try {
    return BigInt(value ?? '0');
  } catch {
    return 0n;
  }
}

const has = (bits, flag) => (bits & flag) === flag;

function helpText() {
  return [
    'Quiz commands:',
    '/start [game]: open a quiz room in this channel',
    '/end: end the room in this channel',
    '/game <game>: switch the game',
    '/host: get a new host link (the old one stops working)',
    '/rooms: list the rooms running in this server',
    '/rank [game|all]: show the leaderboard of this server',
    '/reset <game|all>: reset the scores of this server (Manage Server)',
    '/settings show: show the settings of this server (Manage Server)',
    '/settings host-role [role]: set or clear the role that may host (Manage Server)',
    '/settings lobby <enabled>: list the rooms of this server in the public lobby (Manage Server)',
    '/settings leaderboard <enabled>: count the scores of this server toward the cross-server leaderboard (Manage Server)',
    '/profile public: show your name on the cross-server leaderboard',
    '/profile private: hide your name from the cross-server leaderboard',
    '/profile delete: delete your quiz scores in every server',
    '/help: show this message',
    "/start, /end, /game and /host need Manage Channels or the host role; the room's opener can also use /end, /game and /host",
    'Games:',
    ...GAMES.map((game) => `${game.key}: ${game.title}`),
  ].join('\n');
}

const viewerUrl = (origin, code) => `${origin}/r/${code}`;
const roomStub = (env, guildId, channelId) => env.ROOM.getByName(roomName(guildId, channelId));

// An open D1 row is an orphan when the channel's Room DO is neither open nor ending with its code,
// for example after an open that failed and a close that failed too. A half-ended room finishes its
// own end, and a row younger than ORPHAN_GRACE_MS may belong to a /start still opening its room.
export async function isOrphan(stub, room) {
  if (Date.now() - room.createdAt < ORPHAN_GRACE_MS) return false;
  const info = await stub.info();
  return info.code !== room.code || (!info.open && !info.ending);
}

async function startRoom({ env, discord, interaction, origin, hostUserId }) {
  const { guild_id: guildId, channel_id: channelId, token } = interaction;
  const key = interaction.data.options?.find((o) => o.name === 'game')?.value ?? GAMES[0].key;
  const game = gameByKey(key);
  if (!game) return discord.editOriginal(token, { content: 'Unknown game.' });

  if (await isUserBlocked(env.DB, hostUserId)) return discord.editOriginal(token, { content: USER_BLOCKED });
  if (await isStartBlocked(env.DB, guildId)) return discord.editOriginal(token, { content: GUILD_BLOCKED });

  const now = Date.now();
  const stub = roomStub(env, guildId, channelId);
  const request = { guildId, channelId, hostUserId, now };
  let opened = await openRoom(env.DB, request);
  if (opened.existing) {
    const row = await findOpenRoom(env.DB, opened.existing);
    if (row && (await isOrphan(stub, row))) {
      await closeRoom(env.DB, row.code, Date.now());
      opened = await openRoom(env.DB, request);
    }
  }
  if (opened.existing) {
    return discord.editOriginal(token, {
      content: `There is already a room in this channel: ${viewerUrl(origin, opened.existing)}`,
    });
  }
  if (opened.full === 'guild') {
    return discord.editOriginal(token, { content: 'This server already has 3 rooms running. End one with /end first.' });
  }
  if (opened.full) {
    return discord.editOriginal(token, { content: 'The service is busy. Please try again later.' });
  }

  const { code } = opened;
  let hostSecret;
  let listing;
  try {
    // { lobby: true, guildName } when the server's lobby is on and the server is not blocked.
    listing = await lobbyListing(env.DB, discord, guildId, Date.now());
    ({ hostSecret } = await stub.open({
      code, guildId, channelId, hostUserId, game: game.key, now, ...listing,
    }));
  } catch (err) {
    // No room stands behind the D1 row, so free the channel before reporting.
    await closeRoom(env.DB, code, Date.now());
    throw err;
  }
  const url = viewerUrl(origin, code);
  const lines = [`Quiz room open: ${game.title}`, `Watch: ${url}`, 'Type your answers in this channel.'];
  if (listing.lobby) lines.push(LOBBY_NOTE);
  await discord.postMessage(channelId, lines.join('\n'));
  await discord.editOriginal(token, {
    content: `Host link (keep it private): ${url}#host=${hostSecret}\nUse /host to get a new link.`,
  });
}

async function roomCommand({ env, discord, interaction, origin, name, hostUserId, memberBits, memberRoles, privileged }) {
  const { guild_id: guildId, channel_id: channelId, token } = interaction;
  const edit = (content) => discord.editOriginal(token, { content });

  if (name === 'rooms') {
    const rooms = await listOpenRooms(env.DB, guildId);
    if (rooms.length === 0) return edit('No rooms are running in this server.');
    const { visible, hidden } = await visibleRooms({ discord, interaction, rooms });
    const lines = await Promise.all(
      visible.map(async (room) => {
        const info = await roomStub(env, room.guildId, room.channelId).info();
        const title = gameByKey(info.current)?.title ?? 'ended';
        return `<#${room.channelId}>: ${title}, ${info.viewers} watching, ${viewerUrl(origin, room.code)}`;
      }),
    );
    const head = visible.length === 0 ? 'No rooms you can see are running in this server.' : 'Rooms in this server:';
    const tail = hidden > 0 ? [`(+${hidden} more in channels you cannot see)`] : [];
    return edit([head, ...lines, ...tail].join('\n'));
  }

  if (await isUserBlocked(env.DB, hostUserId)) return edit(USER_BLOCKED);
  const room = await findOpenRoomInChannel(env.DB, guildId, channelId);
  if (!room) return edit(NO_ROOM);
  if (!privileged && room.hostUserId !== hostUserId) {
    const { hostRoleId } = await getGuildSettings(env.DB, guildId);
    if (!canHost({ memberBits, memberRoles, hostRoleId, guildId })) return edit(NEED_MANAGE);
  }
  const stub = roomStub(env, guildId, channelId);

  if (name === 'end') {
    if (await isOrphan(stub, room)) await closeRoom(env.DB, room.code, Date.now());
    else await stub.end('command');
    return edit('Room ended.');
  }
  if (name === 'game') {
    const game = gameByKey(interaction.data.options?.find((o) => o.name === 'game')?.value);
    if (!game) return edit('Unknown game.');
    await stub.hostCommand({ action: 'switch', game: game.key });
    return edit(`Switched to ${game.title}.`);
  }
  const { hostSecret } = await stub.rotateHostSecret();
  return edit(`New host link (the old one stops working): ${viewerUrl(origin, room.code)}#host=${hostSecret}`);
}

// The work of a command after its deferred reply; a failure is logged and the reply says so.
function runAfterReply(ctx, discord, interaction, job) {
  const { name } = interaction.data;
  ctx.waitUntil(
    job.catch(async (err) => {
      console.error(`interaction /${name} failed: ${err?.message ?? err}`);
      try {
        await discord.editOriginal(interaction.token, { content: FAILED });
      } catch (editErr) {
        console.error(`interaction /${name} could not report the failure: ${editErr?.message ?? editErr}`);
      }
    }),
  );
}

export async function handleInteraction(request, env, ctx) {
  const body = await request.text();
  const valid = await verifyDiscordRequest({
    publicKey: env.DISCORD_PUBLIC_KEY,
    signature: request.headers.get('X-Signature-Ed25519'),
    timestamp: request.headers.get('X-Signature-Timestamp'),
    body,
  });
  if (!valid) return new Response('Invalid request signature', { status: 401 });

  let interaction;
  try {
    interaction = JSON.parse(body);
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }
  if (interaction?.type === 1) return Response.json({ type: PONG });
  if (interaction?.type !== 2 || typeof interaction.data?.name !== 'string') {
    return new Response('Unsupported interaction', { status: 400 });
  }

  const name = interaction.data.name;
  if (name === 'help') return reply(helpText());
  // A player's own data: also from a direct message with the bot, so before the server check.
  // Deleting cannot be undone, so it never runs for any other subcommand.
  if (name === 'profile' && interaction.data.options?.some((o) => o.name === 'delete')) {
    const discord = getDiscord(env);
    runAfterReply(ctx, discord, interaction, profileCommand({ env, discord, interaction }));
    return deferred();
  }
  if (name === 'profile') {
    const visibility = interaction.data.options?.find((o) => o.name === 'public' || o.name === 'private');
    if (visibility) {
      return profileVisibilityCommand({ env, interaction, isPublic: visibility.name === 'public' });
    }
  }
  if (!interaction.guild_id) return reply(NEED_SERVER);

  const hostUserId = interaction.member?.user?.id ?? null;
  const memberBits = parseBits(interaction.member?.permissions);
  const privileged = has(memberBits, PERMISSIONS.MANAGE_CHANNELS) || has(memberBits, PERMISSIONS.ADMINISTRATOR);
  const origin = new URL(request.url).origin;
  const discord = getDiscord(env);
  const memberRoles = interaction.member?.roles ?? [];
  const context = { env, discord, interaction, origin, name, hostUserId, privileged, memberBits, memberRoles };

  let job;
  let respond = deferred;
  if (name === 'rank') {
    job = rankCommand(context);
    respond = deferredPublic;
  } else if (name === 'reset') {
    if (!canReset(memberBits)) return reply(NEED_MANAGE_SERVER);
    job = resetCommand(context);
    respond = deferredPublic;
  } else if (name === 'settings') {
    return settingsCommand(context);
  } else if (name === 'start') {
    // Members without the permission bits may still hold the server's host role.
    if (!privileged) {
      let hostRoleId;
      try {
        ({ hostRoleId } = await getGuildSettings(env.DB, interaction.guild_id));
      } catch (err) {
        console.error(`interaction /start could not read the settings: ${err?.message ?? err}`);
        return reply(FAILED);
      }
      if (!canHost({ memberBits, memberRoles, hostRoleId, guildId: interaction.guild_id })) return reply(NEED_MANAGE);
    }
    const appBits = parseBits(interaction.app_permissions);
    const missing = has(appBits, PERMISSIONS.ADMINISTRATOR)
      ? []
      : REQUIRED_BOT_PERMISSIONS.filter(({ bit }) => !has(appBits, bit)).map(({ name: label }) => label);
    if (missing.length > 0) return reply(`I am missing these permissions in this channel: ${missing.join(', ')}`);
    job = startRoom(context);
  } else if (['end', 'game', 'host', 'rooms'].includes(name)) {
    // The room's own host is only known after a D1 lookup, which runs after the deferred reply.
    job = roomCommand(context);
  } else {
    return reply('Unknown command.');
  }

  runAfterReply(ctx, discord, interaction, job);
  return respond();
}
