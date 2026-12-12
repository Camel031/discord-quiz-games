import { hashSecret } from './registry.js';

/** Request header that carries the client key from the Worker to a Room DO. */
export const CLIENT_HEADER = 'X-Quiz-Client';

const KEY_LENGTH = 16;
const IPV6_GROUPS = 8;
const NETWORK_GROUPS = 4; // a /64, which one household or phone usually has for itself

/** The part of an address that stands for one network: a whole IPv4 address, or an IPv6 /64. */
function networkOf(ip) {
  if (!ip.includes(':')) return ip;
  const [left, right] = ip.split('::').map((part) => (part === '' ? [] : part.split(':')));
  // :: stands for as many zero groups as are missing.
  const groups = right === undefined ? left : [...left, ...Array(IPV6_GROUPS - left.length - right.length).fill('0'), ...right];
  return groups.slice(0, NETWORK_GROUPS).map((group) => parseInt(group, 16).toString(16)).join(':');
}

/**
 * A short hash of the network a request comes from, or null when Cloudflare sent no address.
 * Connections are counted by this key, so the address itself is never passed on or stored.
 */
export async function clientKey(request) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip === null) return null;
  return (await hashSecret(networkOf(ip))).slice(0, KEY_LENGTH);
}
