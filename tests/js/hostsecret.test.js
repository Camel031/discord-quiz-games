import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetHostSecret, hostSecretKey, takeHostSecret } from '../../games/shell/hostsecret.js';

const CODE = 'abcde12345';
const SECRET = 'S3cret_-abcdefghijklmnopqrstuvwxyz0123456789';

function fakeStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

function fakePage(url) {
  const location = new URL(url);
  const replaced = [];
  const history = {
    state: { kept: true },
    replaceState(state, title, next) {
      replaced.push({ state, next });
      const target = new URL(next, location);
      location.hash = target.hash;
      location.pathname = target.pathname;
      location.search = target.search;
    },
  };
  return { location, history, replaced };
}

test('a host link moves the secret out of the address bar and into session storage', () => {
  const storage = fakeStorage();
  const { location, history, replaced } = fakePage(`https://quiz.example/r/${CODE}?x=1#host=${SECRET}`);
  assert.equal(takeHostSecret(CODE, { location, history, storage }), SECRET);
  assert.deepEqual(replaced, [{ state: { kept: true }, next: `/r/${CODE}?x=1` }]);
  assert.equal(location.href, `https://quiz.example/r/${CODE}?x=1`);
  assert.equal(storage.getItem(hostSecretKey(CODE)), SECRET);
});

test('a reload finds the secret in session storage', () => {
  const storage = fakeStorage();
  storage.setItem(hostSecretKey(CODE), SECRET);
  const { location, history, replaced } = fakePage(`https://quiz.example/r/${CODE}`);
  assert.equal(takeHostSecret(CODE, { location, history, storage }), SECRET);
  assert.deepEqual(replaced, []);
});

test('the key names the room, so another room in the same tab is a viewer', () => {
  const storage = fakeStorage();
  storage.setItem(hostSecretKey(CODE), SECRET);
  const { location, history } = fakePage('https://quiz.example/r/zzzzzzzzzz');
  assert.equal(takeHostSecret('zzzzzzzzzz', { location, history, storage }), null);
  assert.notEqual(hostSecretKey(CODE), hostSecretKey('zzzzzzzzzz'));
});

test('a new host link replaces the stored secret', () => {
  const storage = fakeStorage();
  storage.setItem(hostSecretKey(CODE), 'old');
  const { location, history } = fakePage(`https://quiz.example/r/${CODE}#host=new`);
  assert.equal(takeHostSecret(CODE, { location, history, storage }), 'new');
  assert.equal(storage.getItem(hostSecretKey(CODE)), 'new');
});

test('a viewer link leaves the address bar alone', () => {
  const { location, history, replaced } = fakePage(`https://quiz.example/r/${CODE}`);
  assert.equal(takeHostSecret(CODE, { location, history, storage: fakeStorage() }), null);
  assert.deepEqual(replaced, []);
});

test('without session storage the secret still works for this page load', () => {
  const { location, history, replaced } = fakePage(`https://quiz.example/r/${CODE}#host=${SECRET}`);
  assert.equal(takeHostSecret(CODE, { location, history, storage: null }), SECRET);
  assert.equal(replaced.length, 1);
});

test('forgetHostSecret removes the stored secret of that room only', () => {
  const storage = fakeStorage();
  storage.setItem(hostSecretKey(CODE), SECRET);
  storage.setItem(hostSecretKey('zzzzzzzzzz'), 'other');
  forgetHostSecret(CODE, storage);
  assert.equal(storage.getItem(hostSecretKey(CODE)), null);
  assert.equal(storage.getItem(hostSecretKey('zzzzzzzzzz')), 'other');
  forgetHostSecret(CODE, null); // no storage: nothing to do
});

test('a storage that throws is reported, not fatal', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const broken = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  const page = fakePage(`https://quiz.example/r/${CODE}#host=${SECRET}`);
  assert.equal(takeHostSecret(CODE, { ...page, storage: broken }), SECRET);
  assert.equal(page.location.hash, '');
  const reload = fakePage(`https://quiz.example/r/${CODE}`);
  assert.equal(takeHostSecret(CODE, { ...reload, storage: broken }), null);
  forgetHostSecret(CODE, broken);
  assert.equal(errors.mock.callCount(), 3);
});
