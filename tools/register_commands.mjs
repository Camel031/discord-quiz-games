// Register the slash commands with Discord.
// Usage:
//   node tools/register_commands.mjs                in the test guild DISCORD_GUILD_ID (takes effect at once)
//   node tools/register_commands.mjs --global       as global commands, in every server with the bot
//   node tools/register_commands.mjs --clear-guild  remove the test guild's own commands (an empty list),
//                                                   so a guild with the global ones does not list each twice
// Reads DISCORD_APP_ID, DISCORD_TOKEN and, except with --global, DISCORD_GUILD_ID from .dev.vars at
// the repository root.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMANDS } from '../worker/commands.js';
import { API_BASE, USER_AGENT } from '../worker/discord.js';

const USAGE = 'Usage: node tools/register_commands.mjs [--global | --clear-guild]';
const DEFAULT_DEV_VARS = join(dirname(fileURLToPath(import.meta.url)), '..', '.dev.vars');

// No argument registers in the test guild; otherwise exactly one of the two flags. Anything else
// is null, so a mistyped flag never falls back to a registration.
function parseMode(args) {
  if (args.length === 0) return 'guild';
  if (args.length === 1 && (args[0] === '--global' || args[0] === '--clear-guild')) return args[0].slice(2);
  return null;
}

// One KEY=VALUE per line. Blank lines, lines starting with # and lines without
// "=" are ignored. Split on the first "=", so a value may contain "=". Values
// are kept exactly as written (quotes included); only a trailing CR is dropped.
export function parseDevVars(text) {
  const vars = {};
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    vars[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }
  return vars;
}

// A bulk overwrite: the commands of guildId, or the application's global commands when guildId is null.
// Discord documents integration_types and contexts for global commands only (and no BOT_DM
// context for guild commands), so a guild gets the commands without them.
const forGuild = ({ integration_types: _types, contexts: _contexts, ...command }) => command;

export function buildRegisterRequest({ appId, guildId, token, commands }) {
  const scope = guildId === null ? '' : `/guilds/${guildId}`;
  const body = guildId === null ? commands : commands.map(forGuild);
  return {
    url: `${API_BASE}/applications/${appId}${scope}/commands`,
    init: {
      method: 'PUT',
      headers: {
        Authorization: `Bot ${token}`,
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
  };
}

export async function run({
  args = [],
  devVarsPath = DEFAULT_DEV_VARS,
  fetchImpl = fetch,
  out = console.log,
  err = console.error,
} = {}) {
  const mode = parseMode(args);
  if (mode === null) {
    err(USAGE);
    return 1;
  }
  let vars;
  try {
    vars = parseDevVars(readFileSync(devVarsPath, 'utf8'));
  } catch (e) {
    err(`Cannot read .dev.vars (${e.code ?? 'error'})`);
    return 1;
  }
  const required = ['DISCORD_APP_ID', 'DISCORD_TOKEN', ...(mode === 'global' ? [] : ['DISCORD_GUILD_ID'])];
  const missing = required.filter((k) => !vars[k]);
  if (missing.length > 0) {
    err(`Missing in .dev.vars: ${missing.join(', ')}`);
    return 1;
  }
  const { url, init } = buildRegisterRequest({
    appId: vars.DISCORD_APP_ID,
    guildId: mode === 'global' ? null : vars.DISCORD_GUILD_ID,
    token: vars.DISCORD_TOKEN,
    commands: mode === 'clear-guild' ? [] : COMMANDS,
  });
  let res;
  try {
    res = await fetchImpl(url, init);
  } catch (e) {
    err(`Request failed: ${e.message}`);
    return 1;
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 500);
    err(`Discord returned HTTP ${res.status}${body ? `: ${body}` : ''}`);
    return 1;
  }
  if (mode === 'clear-guild') out('Guild commands cleared');
  else out(`Registered ${COMMANDS.length} ${mode} commands: ${COMMANDS.map((c) => c.name).join(', ')}`);
  return 0;
}

// True when metaUrl is the module Node started as the entry point. Node sets
// import.meta.url from the realpath of the main module, so argv[1] must be
// realpathed too (symlinks, junctions); Windows paths compare case-insensitively.
export function isMainModule(metaUrl, argv1) {
  if (!argv1) return false;
  let mainUrl;
  try {
    mainUrl = pathToFileURL(realpathSync(resolve(argv1))).href;
  } catch {
    return false;
  }
  return process.platform === 'win32' ? mainUrl.toLowerCase() === metaUrl.toLowerCase() : mainUrl === metaUrl;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  process.exitCode = await run({ args: process.argv.slice(2) });
}
