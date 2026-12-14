// Test keys and tokens in the shape Cloudflare Access sends: an RS256 JWT in the
// Cf-Access-Jwt-Assertion header, checked against the team's certs (/cdn-cgi/access/certs).

export const TEAM = 'https://test.cloudflareaccess.com';
export const AUD = 'test-aud';
export const CERTS_URL = `${TEAM}/cdn-cgi/access/certs`;
export const KID = 'test-kid';
export const EMAIL = 'owner@example.com';

const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

export const generateKey = () => crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);

/** The public half of a key pair as a certs entry (JWK). */
export async function publicJwk(key, kid = KID) {
  return { ...(await crypto.subtle.exportKey('jwk', key.publicKey)), kid };
}

const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const encodeJson = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** A JWT signed with key. alg only labels the header: the signature is always RS256. */
export async function signJwt(payload, { key, kid = KID, alg = 'RS256' }) {
  const head = encodeJson({ alg, kid, typ: 'JWT' });
  const body = encodeJson(payload);
  const data = new TextEncoder().encode(`${head}.${body}`);
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, data);
  return `${head}.${body}.${base64url(new Uint8Array(signature))}`;
}

/** The claims of a token that passes at now (milliseconds); overrides replace single claims. */
export function claims(now, overrides = {}) {
  const seconds = Math.floor(now / 1000);
  return { iss: TEAM, aud: [AUD], exp: seconds + 600, nbf: seconds - 10, email: EMAIL, ...overrides };
}

const urlOf = (input) => (input instanceof Request ? input.url : String(input));

/**
 * Answer fetches of the certs URL with certs() (read at each call, so a test can rotate keys);
 * any other fetch fails, so a test never reaches the network.
 */
export function serveCerts(vi, certs) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = urlOf(input);
    if (url === CERTS_URL) return Response.json(certs());
    throw new Error(`unexpected fetch of ${url}`);
  });
}

/** How many times the spy fetched the certs URL. */
export const certFetches = (spy) => spy.mock.calls.filter(([input]) => urlOf(input) === CERTS_URL).length;
