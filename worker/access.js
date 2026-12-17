import { ACCESS_CERTS_CACHE_MS, ACCESS_CERTS_REFRESH_MIN_MS } from './limits.js';

/**
 * Cloudflare Access in front of /admin. The edge signs each request it lets through with an RS256
 * JWT in Cf-Access-Jwt-Assertion; the Worker checks that token again against the team's public
 * keys, so a gap in the Access setup still shows nothing. Times here are in milliseconds, the
 * token's exp and nbf in seconds.
 */

const ACCESS_HEADER = 'Cf-Access-Jwt-Assertion';

const BASE64URL = /^[A-Za-z0-9_-]*$/;
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

function base64urlBytes(text) {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function decodeObject(part) {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64urlBytes(part)));
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not a JSON object');
  return value;
}

const refused = (reason) => ({ ok: false, reason });
const isTime = (value) => typeof value === 'number' && Number.isFinite(value);

async function signatureHolds(jwk, [head, body, signature]) {
  try {
    const key = await crypto.subtle.importKey('jwk', jwk, RS256, false, ['verify']);
    return await crypto.subtle.verify(RS256, key, base64urlBytes(signature), new TextEncoder().encode(`${head}.${body}`));
  } catch {
    return false; // a key or signature that cannot even be decoded does not verify
  }
}

/**
 * Check an Access token. keys is the keys array of the certs answer (JWKs). The checks run in the
 * order of the reasons: missing, malformed, alg, kid, signature, iss, aud, exp, nbf. Nothing in the
 * payload is read before the signature holds.
 */
export async function verifyAccessJwt(token, { teamDomain, aud, keys, now }) {
  if (typeof token !== 'string' || token === '') return refused('missing');
  const parts = token.split('.');
  // An empty signature is left to the alg and signature checks (alg none is written that way).
  if (parts.length !== 3 || parts[0] === '' || parts[1] === '' || !parts.every((p) => BASE64URL.test(p))) {
    return refused('malformed');
  }
  let header;
  try {
    header = decodeObject(parts[0]);
  } catch {
    return refused('malformed');
  }
  if (header.alg !== 'RS256') return refused('alg');
  const jwk = typeof header.kid === 'string' ? keys.find((k) => k?.kid === header.kid) : undefined;
  if (jwk === undefined) return refused('kid');
  if (!(await signatureHolds(jwk, parts))) return refused('signature');

  let claims;
  try {
    claims = decodeObject(parts[1]);
  } catch {
    return refused('malformed');
  }
  if (typeof teamDomain !== 'string' || teamDomain === '' || claims.iss !== teamDomain) return refused('iss');
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (typeof aud !== 'string' || aud === '' || !audiences.includes(aud)) return refused('aud');
  if (!isTime(claims.exp) || claims.exp * 1000 <= now) return refused('exp');
  if (claims.nbf !== undefined && (!isTime(claims.nbf) || claims.nbf * 1000 > now)) return refused('nbf');
  return { ok: true, email: typeof claims.email === 'string' ? claims.email : '' };
}

// The last keys this isolate fetched, and when it last tried to fetch any.
let cached = null; // { teamDomain, keys, fetchedAt }
let lastFetchAt = -Infinity;

/**
 * The team's public keys (JWKs) from <teamDomain>/cdn-cgi/access/certs, kept for
 * ACCESS_CERTS_CACHE_MS. refresh fetches them again, but at most once per
 * ACCESS_CERTS_REFRESH_MIN_MS; within that time it returns the kept keys. Throws when the fetch fails.
 */
async function accessKeys(teamDomain, now, { refresh = false } = {}) {
  const hit = cached?.teamDomain === teamDomain ? cached : null;
  if (hit && !refresh && now - hit.fetchedAt < ACCESS_CERTS_CACHE_MS) return hit.keys;
  if (hit && refresh && now - lastFetchAt < ACCESS_CERTS_REFRESH_MIN_MS) return hit.keys;
  lastFetchAt = now;
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`the Access certs answered ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.keys)) throw new Error('the Access certs have no keys array');
  cached = { teamDomain, keys: body.keys, fetchedAt: now };
  return body.keys;
}

function denied(reason, ...hint) {
  console.warn('[admin] access denied', reason, ...hint);
  return null;
}

// ACCESS_TEAM_DOMAIN as Access writes it in iss, https://<team>.cloudflareaccess.com, however
// it was typed: with or without the scheme (or with http://), with trailing slashes or spaces.
const teamOrigin = (value) => `https://${value.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '')}`;

/**
 * The owner behind this request, as { email }, or null. Null also when ACCESS_TEAM_DOMAIN or
 * ACCESS_AUD is empty or the keys cannot be fetched: any failure denies. Each denial logs its
 * reason, never the token or the email.
 */
export async function requireAccess(request, env, now) {
  const typed = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  if (typeof typed !== 'string' || typed.trim() === '' || typeof aud !== 'string' || aud === '') {
    return denied('not-configured');
  }
  const teamDomain = teamOrigin(typed);
  // A wrong team domain shows up as a failed certs fetch or as iss; those logs name the setting.
  const teamHint = `(ACCESS_TEAM_DOMAIN is ${teamDomain})`;
  const token = request.headers.get(ACCESS_HEADER);
  if (!token) return denied('missing');
  const check = async (refresh) =>
    verifyAccessJwt(token, { teamDomain, aud, keys: await accessKeys(teamDomain, now, { refresh }), now });
  let result;
  try {
    result = await check(false);
    // Access may have rotated its key since the keys were kept.
    if (!result.ok && result.reason === 'kid') result = await check(true);
  } catch (err) {
    console.error(`[admin] checking the Access token failed ${teamHint}`, err?.message ?? err);
    return denied('certs');
  }
  if (result.ok) return { email: result.email };
  return result.reason === 'iss' ? denied('iss', teamHint) : denied(result.reason);
}
