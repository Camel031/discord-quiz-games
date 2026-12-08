// ==UserScript==
// @name         cchsu.tw games: Discord bridge
// @namespace    local.dc-bridge
// @version      1.6
// @description  Receives guesses from the local Discord bot and types them into the game.
// @match        https://cchsu.tw/projects/taipei-cities/*
// @match        https://cchsu.tw/projects/tra/*
// @match        https://cchsu.tw/projects/tra-east/*
// @match        https://cchsu.tw/projects/metro/*
// @match        https://cchsu.tw/projects/khh_metro/*
// @match        https://cchsu.tw/projects/freeway/*
// @match        https://cchsu.tw/projects/freeway3/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  const WS_URL = 'ws://127.0.0.1:8765';
  const RECONNECT_MS = 2000;
  const TAKEN_OVER = 4000;
  // "/projects/tra-east/" -> "tra-east"; the bot keeps separate scores per game.
  const GAME = location.pathname.split('/').filter(Boolean)[1] || 'unknown';

  // The game replaces document.body when it starts, so the badge lives on <html>.
  const badge = document.createElement('div');
  badge.style.cssText =
    'position:fixed;top:8px;right:8px;z-index:99999;padding:4px 10px;border-radius:6px;' +
    'font:12px/1.4 sans-serif;color:#fff;pointer-events:none;';

  function setBadge(text, color) {
    if (!badge.isConnected) document.documentElement.appendChild(badge);
    badge.textContent = text;
    badge.style.background = color;
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Do not touch the input while the host is composing with an IME.
  let composing = false;
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => { composing = false; }, true);

  async function submitGuess(text) {
    while (composing) await sleep(100);
    const input = document.getElementById('guessInput');
    const form = document.getElementById('guessForm');
    const found = document.getElementById('foundCount');
    const total = document.getElementById('totalCount');
    const feedback = document.getElementById('feedback');
    if (!input || !form || !found || !total) {
      return { error: 'game not started' };
    }
    const before = Number(found.textContent);
    // Keep whatever the host was typing locally.
    const draft = input.value;
    input.value = text;
    // The game starts its timer on input events.
    input.dispatchEvent(new Event('input', { bubbles: true }));
    // The game's submit handler is synchronous, so the count is updated right after this call.
    form.requestSubmit();
    const after = Number(found.textContent);
    input.value = draft;
    const gained = Math.max(0, after - before);
    const message = feedback ? feedback.textContent.trim() : '';
    // The game says "已解鎖: ..." for answers someone already found.
    const status = gained > 0 ? 'correct' : message.startsWith('已解鎖') ? 'already' : 'wrong';
    return { game: GAME, gained, status, found: after, total: Number(total.textContent), message };
  }

  // Guesses run one at a time so each found-count delta belongs to exactly one guess.
  let queue = Promise.resolve();
  let takenOver = false;

  function connect() {
    setBadge('Discord: connecting...', '#888');
    const ws = new WebSocket(WS_URL);

    ws.addEventListener('open', () => {
      setBadge('Discord: connected', '#2e7d32');
      ws.send(JSON.stringify({ type: 'hello', game: GAME }));
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        console.error('[dc-bridge] bad message', event.data, err);
        return;
      }
      if (msg.type !== 'guess') return;
      queue = queue.then(async () => {
        let result;
        try {
          result = await submitGuess(String(msg.text));
        } catch (err) {
          console.error('[dc-bridge] submit failed', err);
          result = { error: String(err) };
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'result', id: msg.id, ...result }));
        }
      });
    });

    ws.addEventListener('close', (event) => {
      if (event.code === TAKEN_OVER) {
        takenOver = true;
        setBadge('Discord: another tab took over (switch back here to reclaim)', '#c62828');
        return;
      }
      setBadge('Discord: disconnected, retrying...', '#c62828');
      setTimeout(connect, RECONNECT_MS);
    });
  }

  // The tab you look at wins back the connection after another tab took it.
  document.addEventListener('visibilitychange', () => {
    if (takenOver && document.visibilityState === 'visible') {
      takenOver = false;
      connect();
    }
  });

  // Only the game screen should connect, not the city picker, and only after
  // the station or district data has loaded (the total is 0 until then).
  function gameReady() {
    const total = document.getElementById('totalCount');
    return Boolean(document.getElementById('guessForm') && total && Number(total.textContent) > 0);
  }

  function whenGameReady(callback) {
    if (gameReady()) {
      callback();
      return;
    }
    setBadge('Discord: waiting for the game to start', '#888');
    const observer = new MutationObserver(() => {
      if (gameReady()) {
        observer.disconnect();
        callback();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  whenGameReady(connect);
})();
