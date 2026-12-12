import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicSite, loadErrorText } from '../../games/shared/publicmode.js';

const CODE = 'abcde12345';

// The window of the page at url; parent is the window of the page that frames it, if any.
function fakeWindow(url, parent) {
  const win = { location: new URL(url) };
  win.parent = parent ?? win;
  return win;
}

// A parent on another origin: the browser throws on every read of its location.
const UNREADABLE_PARENT = {
  get location() {
    throw new Error('Blocked a frame from accessing a cross-origin frame.');
  },
};

test('a page in a public room is public', () => {
  // wrangler dev serves public rooms from 127.0.0.1, so the host alone does not tell.
  const shell = fakeWindow(`http://127.0.0.1:18431/r/${CODE}`);
  assert.equal(isPublicSite(fakeWindow('http://127.0.0.1:18431/universities/', shell)), true);
});

test('the shell itself at /r/<code> is public', () => {
  assert.equal(isPublicSite(fakeWindow(`http://127.0.0.1:18431/r/${CODE}`)), true);
  assert.equal(isPublicSite(fakeWindow(`http://127.0.0.1:18431/r/${CODE}/`)), true);
});

test('a page on 127.0.0.1 outside a room is local', () => {
  for (const origin of ['http://127.0.0.1:8766', 'http://localhost:8766', 'http://[::1]:8766']) {
    const shell = fakeWindow(`${origin}/#universities`);
    assert.equal(isPublicSite(shell), false);
    assert.equal(isPublicSite(fakeWindow(`${origin}/universities/`)), false);
    assert.equal(isPublicSite(fakeWindow(`${origin}/universities/`, shell)), false);
  }
});

test('a page served from another host is public', () => {
  assert.equal(isPublicSite(fakeWindow('https://quiz.example/universities/')), true);
});

test('a parent that cannot be read counts as not public', () => {
  assert.equal(isPublicSite(fakeWindow('http://127.0.0.1:8766/universities/', UNREADABLE_PARENT)), false);
});

test('loadErrorText picks the right text', () => {
  const err = new Error('public.json: HTTP 500');
  assert.equal(loadErrorText(err, fakeWindow('https://quiz.example/universities/')), '載入失敗，請稍後重新整理頁面。');
  assert.equal(
    loadErrorText(err, fakeWindow('http://127.0.0.1:8766/universities/')),
    '載入失敗：public.json: HTTP 500。請確認 bot 正在執行，並透過 http://127.0.0.1:8766/ 開啟這個頁面。',
  );
});
