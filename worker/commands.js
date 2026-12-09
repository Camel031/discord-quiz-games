import { GAMES } from './games.js';

export const PERMISSIONS = {
  ADMINISTRATOR: 8n,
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

const STRING_OPTION = 3;
const choices = () => GAMES.map(({ title, key }) => ({ name: title, value: key }));
const gameOption = (required) => ({
  type: STRING_OPTION,
  name: 'game',
  description: 'Which game to play',
  required,
  choices: choices(),
});
const HOST_ONLY = '16';

export const COMMANDS = [
  { name: 'start', description: 'Open a quiz room in this channel', default_member_permissions: HOST_ONLY, options: [gameOption(false)] },
  { name: 'end', description: 'End the quiz room in this channel', default_member_permissions: HOST_ONLY },
  { name: 'game', description: 'Switch the game in this channel', default_member_permissions: HOST_ONLY, options: [gameOption(true)] },
  { name: 'host', description: 'Get a new host link for this channel', default_member_permissions: HOST_ONLY },
  { name: 'rooms', description: 'List the quiz rooms running in this server' },
  { name: 'help', description: 'Show the quiz commands' },
];
