import { GAMES } from './games.js';

export const PERMISSIONS = {
  ADMINISTRATOR: 8n,
  MANAGE_GUILD: 32n,
  MANAGE_CHANNELS: 16n,
  ADD_REACTIONS: 64n,
  VIEW_CHANNEL: 1024n,
  SEND_MESSAGES: 2048n,
  READ_MESSAGE_HISTORY: 65536n,
};

export const REQUIRED_BOT_PERMISSIONS = [
  { bit: PERMISSIONS.VIEW_CHANNEL, name: 'View Channel' },
  { bit: PERMISSIONS.SEND_MESSAGES, name: 'Send Messages' },
  { bit: PERMISSIONS.ADD_REACTIONS, name: 'Add Reactions' },
  { bit: PERMISSIONS.READ_MESSAGE_HISTORY, name: 'Read Message History' },
];

const SUBCOMMAND = 1;
const STRING_OPTION = 3;
const BOOLEAN_OPTION = 5;
const ROLE_OPTION = 8;
const choices = () => GAMES.map(({ title, key }) => ({ name: title, value: key }));
const gameOption = (required) => ({
  type: STRING_OPTION,
  name: 'game',
  description: 'Which game to play',
  required,
  choices: choices(),
});
const scoreOption = (required, withGlobal = false) => ({
  type: STRING_OPTION,
  name: 'game',
  description: withGlobal ? 'Which game, all, or the cross-server board' : 'Which game, or all',
  required,
  choices: [
      ...choices(),
      { name: 'All games', value: 'all' },
      ...(withGlobal ? [{ name: 'Cross-server leaderboard', value: 'global' }] : []),
    ],
});
const MANAGE_SERVER_ONLY = '32';

// Where a command can be used (Discord applies both only to global commands): the bot is
// installed to servers only (integration type GUILD_INSTALL 0), and only /help and /profile
// also answer in a direct message with the bot (context BOT_DM 1; GUILD is 0).
const GUILD_INSTALL = 0;
const GUILD = 0;
const BOT_DM = 1;
const IN_SERVERS = { integration_types: [GUILD_INSTALL], contexts: [GUILD] };
const IN_SERVERS_AND_DM = { integration_types: [GUILD_INSTALL], contexts: [GUILD, BOT_DM] };

export const COMMANDS = [
  { name: 'start', description: 'Open a quiz room in this channel', options: [gameOption(false)], ...IN_SERVERS },
  { name: 'end', description: 'End the quiz room in this channel', ...IN_SERVERS },
  { name: 'game', description: 'Switch the game in this channel', options: [gameOption(true)], ...IN_SERVERS },
  { name: 'host', description: 'Get a new host link for this channel', ...IN_SERVERS },
  { name: 'rooms', description: 'List the quiz rooms running in this server', ...IN_SERVERS },
  {
    name: 'rank',
    description: "Show this server's leaderboard or the cross-server one",
    options: [scoreOption(false, true)],
    ...IN_SERVERS,
  },
  {
    name: 'reset',
    description: "Reset this server's scores",
    default_member_permissions: MANAGE_SERVER_ONLY,
    options: [scoreOption(true)],
    ...IN_SERVERS,
  },
  {
    name: 'settings',
    description: 'Show or change the settings of this server',
    default_member_permissions: MANAGE_SERVER_ONLY,
    options: [
      { type: SUBCOMMAND, name: 'show', description: "Show this server's quiz settings" },
      {
        type: SUBCOMMAND,
        name: 'host-role',
        description: 'Set or clear the role that may host',
        options: [{ type: ROLE_OPTION, name: 'role', description: 'The role that may host', required: false }],
      },
      {
        type: SUBCOMMAND,
        name: 'lobby',
        description: "List this server's rooms in the public lobby",
        options: [{ type: BOOLEAN_OPTION, name: 'enabled', description: 'List rooms in the lobby', required: true }],
      },
      {
        type: SUBCOMMAND,
        name: 'leaderboard',
        description: "Count this server's scores toward the cross-server leaderboard",
        options: [
          { type: BOOLEAN_OPTION, name: 'enabled', description: 'Count scores toward the leaderboard', required: true },
        ],
      },
    ],
    ...IN_SERVERS,
  },
  {
    name: 'profile',
    description: 'Manage your quiz data',
    options: [
      { type: SUBCOMMAND, name: 'delete', description: 'Delete your quiz scores in every server' },
      { type: SUBCOMMAND, name: 'public', description: 'Show your name on the cross-server leaderboard' },
      { type: SUBCOMMAND, name: 'private', description: 'Hide your name from the cross-server leaderboard' },
    ],
    ...IN_SERVERS_AND_DM,
  },
  { name: 'help', description: 'Show the quiz commands', ...IN_SERVERS_AND_DM },
];
