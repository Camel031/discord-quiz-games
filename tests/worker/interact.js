import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../../worker/index.js';

export const ORIGIN = 'https://quiz.example';
const TIMESTAMP = '1700000000';

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
let keys = null;
let publicKey = null;

/** Make the signing key pair; call once in beforeAll before using interact. */
export async function setupInteractions() {
  keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  publicKey = toHex(await crypto.subtle.exportKey('raw', keys.publicKey));
}

async function sign(body) {
  const data = new TextEncoder().encode(TIMESTAMP + body);
  return toHex(await crypto.subtle.sign('Ed25519', keys.privateKey, data));
}

/** Send a signed interaction through worker.fetch and wait for the deferred work. */
export async function interact(payload, { signature, method = 'POST', raw } = {}) {
  const body = raw ?? JSON.stringify(payload);
  const headers = {
    'X-Signature-Ed25519': signature ?? (await sign(body)),
    'X-Signature-Timestamp': TIMESTAMP,
  };
  const ctx = createExecutionContext();
  const init = method === 'POST' ? { method, headers, body } : { method, headers };
  const res = await worker.fetch(
    new Request(`${ORIGIN}/interactions`, init),
    { ...env, DISCORD_PUBLIC_KEY: publicKey, DISCORD_APP_ID: 'app' },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const MANAGE_CHANNELS = '16';
const BOT_OK = String(1024 + 2048 + 64 + 65536);
let counter = 0;

/** A slash command interaction; permissions are the member's bits as a string. */
export function command(
  name,
  { options, permissions = MANAGE_CHANNELS, appPermissions = BOT_OK, userId = 'user-1', guildId, channelId, roles } = {},
) {
  counter += 1;
  return {
    type: 2,
    token: `token-${counter}`,
    guild_id: guildId,
    channel_id: channelId,
    member: { permissions, user: { id: userId }, ...(roles ? { roles } : {}) },
    app_permissions: appPermissions,
    data: { name, options },
  };
}

/** A slash command from a direct message with the bot: only user, no guild_id or member. */
export function directMessage(name, { options, userId = 'user-1' } = {}) {
  counter += 1;
  return { type: 2, token: `token-${counter}`, user: { id: userId }, data: { name, options } };
}
