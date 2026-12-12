import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientKey } from '../../worker/clientkey.js';

const keyOf = (ip) => clientKey(new Request('https://quiz.example/ws/x', { headers: { 'CF-Connecting-IP': ip } }));

test('same IPv4 same key', async () => {
  assert.equal(await keyOf('203.0.113.9'), await keyOf('203.0.113.9'));
  assert.notEqual(await keyOf('203.0.113.9'), await keyOf('203.0.113.10'));
});

test('IPv6 addresses in one /64 share a key', async () => {
  const key = await keyOf('2001:db8:1:2::5');
  assert.equal(await keyOf('2001:db8:1:2:aaaa::1'), key);
  // The same network written out in full, in capitals and with leading zeros.
  assert.equal(await keyOf('2001:0DB8:0001:0002:0000:0000:0000:0005'), key);
});

test('another /64 gets another key', async () => {
  const key = await keyOf('2001:db8:1:2::5');
  assert.notEqual(await keyOf('2001:db8:1:3::5'), key);
  // :: may stand for groups inside the first four: these are 2001:db8:0:0 and 0:0:0:0.
  assert.notEqual(await keyOf('2001:db8::1:2:0:5'), key);
  assert.equal(await keyOf('2001:db8::1:2:0:5'), await keyOf('2001:db8:0:0:9::'));
  assert.equal(await keyOf('::1'), await keyOf('0:0:0:0:8::'));
});

test('the key is 16 hex characters and not the address', async () => {
  for (const ip of ['203.0.113.9', '2001:db8:1:2::5']) {
    const key = await keyOf(ip);
    assert.match(key, /^[0-9a-f]{16}$/);
    assert.equal(key.includes(ip), false);
  }
});

test('no header gives null', async () => {
  assert.equal(await clientKey(new Request('https://quiz.example/ws/x')), null);
});
