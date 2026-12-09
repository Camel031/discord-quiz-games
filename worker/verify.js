// Discord interaction request verification (Ed25519), web-standard APIs only.

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

const PUBLIC_KEY = /^[0-9a-fA-F]{64}$/;
let reportedBadKey = false; // once per isolate

export async function verifyDiscordRequest({ publicKey, signature, timestamp, body }) {
  if (typeof publicKey !== 'string' || !PUBLIC_KEY.test(publicKey)) {
    if (!reportedBadKey) {
      reportedBadKey = true;
      console.error('[verify] DISCORD_PUBLIC_KEY is missing or not 64 hex characters, so every interaction gets 401');
    }
    return false;
  }
  const keyBytes = hexToBytes(publicKey);
  const sigBytes = hexToBytes(signature);
  if (!keyBytes || !sigBytes || typeof timestamp !== 'string' || typeof body !== 'string') return false;
  try {
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'Ed25519' }, false, ['verify']);
    const data = new TextEncoder().encode(timestamp + body);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, sigBytes, data);
  } catch {
    return false;
  }
}
