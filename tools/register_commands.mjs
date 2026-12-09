// Register the slash commands in one test guild.
// Usage: node tools/register_commands.mjs
// Reads DISCORD_APP_ID, DISCORD_TOKEN and DISCORD_GUILD_ID from .dev.vars at the repository root.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMANDS } from '../worker/commands.js';
import { API_BASE, USER_AGENT } from '../worker/discord.js';

const REQUIRED = ['DISCORD_APP_ID', 'DISCORD_TOKEN', 'DISCORD_GUILD_ID'];
const DEFAULT_DEV_VARS = join(dirname(fileURLToPath(import.meta.url)), '..', '.dev.vars');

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

export function buildRegisterRequest({ appId, guildId, token, commands }) {
  return {
    url: `${API_BASE}/applications/${appId}/guilds/${guildId}/commands`,
    init: {
      method: 'PUT',
      headers: {
        Authorization: `Bot ${token}`,
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
    },
  };
}

export async function run({ devVarsPath = DEFAULT_DEV_VARS, fetchImpl = fetch, out = console.log, err = console.error } = {}) {
  let vars;
  try {
    vars = parseDevVars(readFileSync(devVarsPath, 'utf8'));
  } catch (e) {
    err(`Cannot read .dev.vars (${e.code ?? 'error'})`);
    return 1;
  }
  const missing = REQUIRED.filter((k) => !vars[k]);
  if (missing.length > 0) {
    err(`Missing in .dev.vars: ${missing.join(', ')}`);
    return 1;
  }
  const { url, init } = buildRegisterRequest({
    appId: vars.DISCORD_APP_ID,
    guildId: vars.DISCORD_GUILD_ID,
    token: vars.DISCORD_TOKEN,
    commands: COMMANDS,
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
  out(`Registered ${COMMANDS.length} commands: ${COMMANDS.map((c) => c.name).join(', ')}`);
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
  process.exitCode = await run();
}
