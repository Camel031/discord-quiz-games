import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { requireAccess, verifyAccessJwt } from '../../worker/access.js';
import { ACCESS_CERTS_CACHE_MS, ACCESS_CERTS_REFRESH_MIN_MS } from '../../worker/limits.js';
import { AUD, EMAIL, TEAM, certFetches, claims, generateKey, publicJwk, serveCerts, signJwt } from './accesstoken.js';

let key;
let otherKey;
let keys;

beforeAll(async () => {
  key = await generateKey();
  otherKey = await generateKey();
  keys = [await publicJwk(key)];
});
afterEach(() => vi.restoreAllMocks());

const verify = (token, now = Date.now()) => verifyAccessJwt(token, { teamDomain: TEAM, aud: AUD, keys, now });
const reason = async (token, now) => (await verify(token, now)).reason;
const seconds = (now) => Math.floor(now / 1000);

describe('verifyAccessJwt', () => {
  it('a valid token passes', async () => {
    const now = Date.now();
    expect(await verify(await signJwt(claims(now), { key }), now)).toEqual({ ok: true, email: EMAIL });
    // aud may also come as a single string; nbf is optional.
    const single = await signJwt(claims(now, { aud: AUD, nbf: undefined }), { key });
    expect(await verify(single, now)).toEqual({ ok: true, email: EMAIL });
  });

  it('a wrong aud is refused', async () => {
    const now = Date.now();
    expect(await reason(await signJwt(claims(now, { aud: ['other-aud'] }), { key }), now)).toBe('aud');
    expect(await reason(await signJwt(claims(now, { aud: 'other-aud' }), { key }), now)).toBe('aud');
    expect(await reason(await signJwt(claims(now, { aud: undefined }), { key }), now)).toBe('aud');
  });

  it('an expired token is refused', async () => {
    const now = Date.now();
    expect(await reason(await signJwt(claims(now, { exp: seconds(now) - 1 }), { key }), now)).toBe('exp');
    expect(await reason(await signJwt(claims(now, { exp: undefined }), { key }), now)).toBe('exp');
  });

  it('a missing token is refused', async () => {
    expect(await reason(null)).toBe('missing');
    expect(await reason('')).toBe('missing');
    expect(await reason(undefined)).toBe('missing');
  });

  it('a bad signature is refused', async () => {
    const now = Date.now();
    // Another key under the same kid.
    expect(await reason(await signJwt(claims(now), { key: otherKey }), now)).toBe('signature');
    // One character of the payload changed.
    const [head, body, signature] = (await signJwt(claims(now), { key })).split('.');
    const changed = body.slice(0, 5) + (body[5] === 'A' ? 'B' : 'A') + body.slice(6);
    expect(await reason(`${head}.${changed}.${signature}`, now)).toBe('signature');
  });

  it('a token from another team is refused', async () => {
    const now = Date.now();
    const token = await signJwt(claims(now, { iss: 'https://other.cloudflareaccess.com' }), { key });
    expect(await reason(token, now)).toBe('iss');
  });

  it('only RS256 is accepted', async () => {
    const now = Date.now();
    expect(await reason(await signJwt(claims(now), { key, alg: 'none' }), now)).toBe('alg');
    expect(await reason(await signJwt(claims(now), { key, alg: 'HS256' }), now)).toBe('alg');
    // An unsigned token, as alg none is written.
    const [head, body] = (await signJwt(claims(now), { key, alg: 'none' })).split('.');
    expect(await reason(`${head}.${body}.`, now)).toBe('alg');
  });

  it('a token that is not valid yet is refused', async () => {
    const now = Date.now();
    expect(await reason(await signJwt(claims(now, { nbf: seconds(now) + 600 }), { key }), now)).toBe('nbf');
  });

  it('a token that is not a JWT is malformed', async () => {
    const now = Date.now();
    const [, body, signature] = (await signJwt(claims(now), { key })).split('.');
    const notJson = btoa('not json').replace(/=+$/, '');
    for (const token of ['abc', 'a.b', 'a.b.c.d', `!!.${body}.${signature}`, `${notJson}.${body}.${signature}`, `.${body}.${signature}`]) {
      expect(await reason(token, now), token).toBe('malformed');
    }
    // Signed, but the payload is not a JSON object.
    expect(await reason(await signJwt('just text', { key }), now)).toBe('malformed');
  });

  it('a token signed by an unknown key is refused', async () => {
    const now = Date.now();
    expect(await reason(await signJwt(claims(now), { key, kid: 'other-kid' }), now)).toBe('kid');
    expect(await reason(await signJwt(claims(now), { key, kid: null }), now)).toBe('kid');
  });

  it('the payload is not read before the signature is checked', async () => {
    const now = Date.now();
    const wrong = claims(now, { iss: 'https://other.cloudflareaccess.com', exp: seconds(now) - 1 });
    expect(await reason(await signJwt(wrong, { key: otherKey }), now)).toBe('signature');
    // With a good signature the checks run in the documented order: iss before exp.
    expect(await reason(await signJwt(wrong, { key }), now)).toBe('iss');
  });
});

describe('requireAccess', () => {
  const configured = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
  const request = (token) =>
    new Request('https://quiz.example/admin/', token ? { headers: { 'Cf-Access-Jwt-Assertion': token } } : {});
  // The key cache is module state: each test starts past every earlier test's cache time, so it
  // does not depend on which keys earlier tests fetched or when (pre-flight S11).
  let clock = Date.now();
  const freshNow = () => (clock += 2 * ACCESS_CERTS_CACHE_MS);

  it('a valid token gives its email, and the keys are cached', async () => {
    const spy = serveCerts(vi, () => ({ keys }));
    const now = freshNow();
    const token = await signJwt(claims(now), { key });
    expect(await requireAccess(request(token), configured, now)).toEqual({ email: EMAIL });
    expect(await requireAccess(request(token), configured, now + 1000)).toEqual({ email: EMAIL });
    expect(certFetches(spy)).toBe(1);
    // After the cache time the keys are fetched again.
    const later = now + ACCESS_CERTS_CACHE_MS;
    expect(await requireAccess(request(await signJwt(claims(later), { key })), configured, later)).toEqual({ email: EMAIL });
    expect(certFetches(spy)).toBe(2);
  });

  it('an unknown kid refreshes the keys at most once a minute', async () => {
    let certs = { keys };
    const spy = serveCerts(vi, () => certs);
    const now = freshNow();
    expect(await requireAccess(request(await signJwt(claims(now), { key })), configured, now)).not.toBeNull();
    const fetchedBefore = certFetches(spy);

    const rotated = await generateKey();
    const unknown = await signJwt(claims(now), { key: rotated, kid: 'rotated-kid' });
    const first = now + ACCESS_CERTS_REFRESH_MIN_MS;
    expect(await requireAccess(request(unknown), configured, first)).toBeNull();
    expect(await requireAccess(request(unknown), configured, first + 1000)).toBeNull();
    expect(certFetches(spy) - fetchedBefore).toBe(1);

    // Once Access publishes the new key, the next refresh a minute later finds it.
    certs = { keys: [...keys, await publicJwk(rotated, 'rotated-kid')] };
    expect(await requireAccess(request(unknown), configured, first + 1000 + ACCESS_CERTS_REFRESH_MIN_MS)).toEqual({ email: EMAIL });
    expect(certFetches(spy) - fetchedBefore).toBe(2);
  });

  it('access is denied while it is not configured', async () => {
    const spy = serveCerts(vi, () => ({ keys }));
    const now = freshNow();
    const token = await signJwt(claims(now), { key });
    for (const env of [{ ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: AUD }, { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: '' }, {}]) {
      expect(await requireAccess(request(token), env, now)).toBeNull();
    }
    expect(certFetches(spy)).toBe(0);
  });

  it('access is denied when the keys cannot be fetched', async () => {
    const now = freshNow();
    const token = await signJwt(claims(now), { key });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    expect(await requireAccess(request(token), configured, now)).toBeNull();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('busy', { status: 503 }));
    expect(await requireAccess(request(token), configured, now + 1)).toBeNull();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ keys: 'none' }));
    expect(await requireAccess(request(token), configured, now + 2)).toBeNull();
  });

  it('a team domain with a trailing slash or without https:// is read as the team', async () => {
    const spy = serveCerts(vi, () => ({ keys }));
    const now = freshNow();
    const token = await signJwt(claims(now), { key });
    const bare = TEAM.replace('https://', '');
    for (const teamDomain of [`${TEAM}/`, bare, `${bare}/`, ` ${TEAM} `, TEAM.replace('https://', 'http://')]) {
      expect(await requireAccess(request(token), { ...configured, ACCESS_TEAM_DOMAIN: teamDomain }, now)).toEqual({ email: EMAIL });
    }
    // serveCerts fails any other URL, and the keys are kept for the team, not for how it was written.
    expect(certFetches(spy)).toBe(1);
  });

  it('a denial that a wrong team domain may cause names the setting', async () => {
    serveCerts(vi, () => ({ keys }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const now = freshNow();
    const other = 'https://other.cloudflareaccess.com';
    const token = await signJwt(claims(now), { key });
    // Another team's keys cannot be fetched here (serveCerts fails them).
    expect(await requireAccess(request(token), { ...configured, ACCESS_TEAM_DOMAIN: other }, now)).toBeNull();
    expect(error.mock.calls).toEqual([
      [`[admin] checking the Access token failed (ACCESS_TEAM_DOMAIN is ${other})`, `unexpected fetch of ${other}/cdn-cgi/access/certs`],
    ]);
    // The keys are right but the token names another team.
    const foreign = await signJwt(claims(now, { iss: other }), { key });
    expect(await requireAccess(request(foreign), configured, now)).toBeNull();
    expect(warn.mock.calls).toEqual([
      ['[admin] access denied', 'certs'],
      ['[admin] access denied', 'iss', `(ACCESS_TEAM_DOMAIN is ${TEAM})`],
    ]);
  });

  it('a denial is logged with its reason, without the token or the email', async () => {
    serveCerts(vi, () => ({ keys }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const now = freshNow();
    const expired = await signJwt(claims(now, { exp: seconds(now) - 1 }), { key });
    expect(await requireAccess(request(expired), configured, now)).toBeNull();
    expect(await requireAccess(request(null), configured, now)).toBeNull();
    expect(warn.mock.calls).toEqual([
      ['[admin] access denied', 'exp'],
      ['[admin] access denied', 'missing'],
    ]);
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).not.toContain(expired);
    expect(logged).not.toContain(EMAIL);
  });
});
