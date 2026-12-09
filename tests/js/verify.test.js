import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyDiscordRequest } from '../../worker/verify.js';

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sign(timestamp, body) {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKey = toHex(await crypto.subtle.exportKey('raw', pair.publicKey));
  const sig = await crypto.subtle.sign(
    { name: 'Ed25519' },
    pair.privateKey,
    new TextEncoder().encode(timestamp + body),
  );
  return { publicKey, signature: toHex(sig) };
}

// First in the file: the error is logged once per isolate.
test('a missing or malformed public key is reported once and verifies nothing', async (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const { signature } = await sign('1', 'x');
  for (const publicKey of [undefined, '', 'ab'.repeat(31), 'ab'.repeat(33), 'zz'.repeat(32)]) {
    assert.equal(await verifyDiscordRequest({ publicKey, signature, timestamp: '1', body: 'x' }), false);
  }
  assert.equal(errors.mock.callCount(), 1);
  assert.match(errors.mock.calls[0].arguments.join(' '), /DISCORD_PUBLIC_KEY/);
});

test('a correct signature verifies', async () => {
  const { publicKey, signature } = await sign('1700000000', '{"type":1}');
  assert.equal(await verifyDiscordRequest({ publicKey, signature, timestamp: '1700000000', body: '{"type":1}' }), true);
});

test('a changed body fails', async () => {
  const { publicKey, signature } = await sign('1700000000', '{"type":1}');
  assert.equal(await verifyDiscordRequest({ publicKey, signature, timestamp: '1700000000', body: '{"type":2}' }), false);
});

test('a malformed hex signature returns false without throwing', async () => {
  const { publicKey } = await sign('1', 'x');
  assert.equal(await verifyDiscordRequest({ publicKey, signature: 'zz', timestamp: '1', body: 'x' }), false);
  assert.equal(await verifyDiscordRequest({ publicKey: 'zz', signature: 'aa', timestamp: '1', body: 'x' }), false);
  assert.equal(await verifyDiscordRequest({ publicKey, signature: undefined, timestamp: '1', body: 'x' }), false);
});
