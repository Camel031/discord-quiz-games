import { createLocalRoom } from '../shared/localroom.js';
import { createRemoteRoom } from '../shared/remoteroom.js';
import { forgetHostSecret, takeHostSecret } from './hostsecret.js';

// Shell page: one tab per game, one iframe per game, the single Discord bridge connection, and
// the local room that matches answers and keeps the state of every game. A game page only shows
// its snapshot and events (window.gameView; see the contract in shared/gamekit.js).
//
// Two modes. At /r/<code> (public mode) there is no bridge and no local room: the room lives on
// the worker and `remote` (shared/remoteroom.js) brings its snapshots and events. Everywhere else
// (single-machine mode) the shell works as it always did.
(() => {
  'use strict';

  const REGISTRY_URL = '/shell/games.json';
  const PUBLIC_PATH = /^\/r\/([a-z0-9]{10})\/?$/;
  const VIEWER_TAB_TITLE = '由主持人切換';
  // Public mode: viewers cannot start a bot, so they only get told to come back later.
  const PUBLIC_LOAD_ERROR = '載入失敗，請稍後重新整理頁面。';
  const publicMatch = PUBLIC_PATH.exec(location.pathname);

  const tabsEl = document.getElementById('tabs');
  const stageEl = document.getElementById('stage');
  const messageEl = document.getElementById('shellMessage');
  const noticeEl = document.getElementById('gameNotice');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const games = new Map(); // key -> registry entry
  // key -> { iframe, loaded, view, viewState, unsubscribe, pageFailed }. view is the gameView of the
  // page the frame loaded last; viewState is 'ready' once that page got its snapshot, or 'failed'.
  // pageFailed is set when the failure was the page's own (its ready promise rejected).
  const frames = new Map();
  const roomLoads = new Map(); // key -> promise while that game's rules and answers load
  let current = null;
  const room = publicMatch ? null : createLocalRoom({ current });
  // The host secret comes in the URL fragment, which the browser never sends to a server, and moves
  // to sessionStorage at once so it is not left on a shared screen (shell/hostsecret.js).
  const storage = publicMatch ? sessionStorageOrNull() : null;
  let hostSecret = publicMatch ? takeHostSecret(publicMatch[1], { location, history, storage }) : null;
  const remote = publicMatch ? createRemoteRoom({ code: publicMatch[1], token: hostSecret }) : null;
  let listFailed = false; // the game list did not load: its error stays on screen
  let roomOver = false; // public mode: the room ended or is gone, so the games are hidden
  let bridge = null;
  let discordStatus = { text: '連線中', kind: '' };

  function sessionStorageOrNull() {
    try {
      return window.sessionStorage;
    } catch (err) {
      console.error('[shell] sessionStorage is not available, so a reload of the host page opens it as a viewer', err);
      return null;
    }
  }

  // ---------- talking to the games ----------

  // Always read the page's object afresh: a game reloading its own frame replaces it.
  function viewOf(key) {
    const frame = frames.get(key);
    if (!frame) return null;
    try {
      const win = frame.iframe.contentWindow;
      return (win && win.gameView) || null;
    } catch (err) {
      console.error(`[shell] cannot reach the ${key} frame`, err);
      return null;
    }
  }

  function callGame(key, method, ...args) {
    const page = viewOf(key);
    if (!page || typeof page[method] !== 'function') return;
    try {
      page[method](...args);
    } catch (err) {
      console.error(`[shell] ${key}.${method} failed`, err);
    }
  }

  // ---------- the local room ----------

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  }

  // Put a game's rules and answers into the room, once.
  function loadRoomData(key) {
    if (room.has(key)) return Promise.resolve();
    if (!roomLoads.has(key)) {
      const { path } = games.get(key);
      const loading = Promise.all([import(`${path}rules.js`), fetchJson(`${path}answers.json`)])
        .then(([{ default: rules }, answers]) => room.add({ key, rules, answers }))
        // After a failure the game's next frame load tries again.
        .finally(() => roomLoads.delete(key));
      roomLoads.set(key, loading);
    }
    return roomLoads.get(key);
  }

  function detachView(frame) {
    if (frame.unsubscribe) frame.unsubscribe();
    frame.unsubscribe = null;
    frame.view = null;
    frame.viewState = 'pending';
    frame.pageFailed = false;
  }

  // Once both the page and the room's data are ready, give the page a snapshot, then pass it
  // that game's events. Events from before load() are already in the snapshot.
  function attachView(key, frame, view) {
    frame.view = view;
    if (remote) {
      attachRemoteView(key, frame, view);
      return;
    }
    // A page whose own data failed shows its own error or empty state, so it stays in view.
    const pageReady = Promise.resolve(view.ready).catch((err) => {
      if (frame.view === view) frame.pageFailed = true;
      throw err;
    });
    Promise.all([pageReady, loadRoomData(key)])
      .then(() => {
        if (frame.view !== view) return; // the frame loaded another page meanwhile
        // A command that throws (an unknown action) becomes a rejected promise.
        const host = { send: (cmd) => new Promise((resolve) => resolve(room.command({ ...cmd, game: key }))) };
        view.load(room.snapshot(key), host);
        frame.unsubscribe = room.subscribe((event) => {
          // Skip a page that is being replaced; the next one gets its own snapshot.
          if (event.game !== key || viewOf(key) !== view) return;
          try {
            view.apply(event);
          } catch (err) {
            // The page no longer matches the room: stop sending it events and fail the game, as when it
            // fails to load, until the frame loads again.
            console.error(`[shell] ${key} failed to show a ${event.kind} event`, err);
            frame.unsubscribe();
            frame.unsubscribe = null;
            frame.viewState = 'failed';
            refreshStage();
          }
        });
        frame.viewState = 'ready';
      })
      .catch((err) => {
        console.error(`[shell] ${key} failed to load`, err);
        if (frame.view === view) frame.viewState = 'failed';
      })
      .finally(refreshStage);
  }

  // ---------- public mode: the room on the worker ----------

  // The host sends commands for its game; a viewer's page gets null and shows no controls.
  function remoteHost(key) {
    return remote.role === 'host' ? { send: (cmd) => remote.command({ ...cmd, game: key }) } : null;
  }

  // Give the page a full snapshot, once the page itself is ready and the room has sent one. Runs
  // again for every new snapshot (first load, resync, reconnect).
  function loadRemoteFrame(key, frame, view) {
    if (!view || frame.view !== view || !frame.pageOk || !remote.has(key) || viewOf(key) !== view) return;
    try {
      view.load(remote.snapshot(key), remoteHost(key));
      frame.viewState = 'ready';
    } catch (err) {
      console.error(`[shell] ${key} failed to show the room`, err);
      frame.viewState = 'failed';
    }
    refreshStage();
  }

  function attachRemoteView(key, frame, view) {
    frame.pageOk = false;
    Promise.resolve(view.ready)
      .then(() => {
        if (frame.view !== view) return;
        frame.pageOk = true;
        loadRemoteFrame(key, frame, view);
      })
      .catch((err) => {
        console.error(`[shell] ${key} failed to load`, err);
        if (frame.view !== view) return;
        frame.pageFailed = true;
        frame.viewState = 'failed';
        refreshStage();
      });
  }

  function onRemoteEvent(event) {
    const frame = frames.get(event.game);
    if (frame && frame.viewState === 'ready' && viewOf(event.game) === frame.view) {
      try {
        frame.view.apply(event);
      } catch (err) {
        // The page no longer matches the room; it gets a new snapshot on the next reload.
        console.error(`[shell] ${event.game} failed to show a ${event.kind} event`, err);
        frame.viewState = 'failed';
        refreshStage();
      }
    }
    if (event.kind === 'switch') showRemoteGame(event.current ?? event.game);
  }

  function onRemoteReload() {
    for (const [key, frame] of frames) loadRemoteFrame(key, frame, frame.view);
    showRemoteGame(remote.current);
    markTabRoles();
  }

  // The host's and the viewers' current game is whatever the room's last switch event says.
  function showRemoteGame(key) {
    if (roomOver || key === current || !isPlayable(key)) return;
    const previous = current;
    current = key;
    if (previous) callGame(previous, 'setActive', false);
    const frame = frames.get(key) || createFrame(key);
    for (const [k, f] of frames) f.iframe.classList.toggle('active', k === key);
    if (frame.loaded) callGame(key, 'setActive', true);
    markCurrentTab();
    if (frame.loaded) showDiscordStatus(key);
    refreshStage();
  }

  function onRemoteTab(key) {
    if (remote.role !== 'host') return;
    // The tab changes when the room's switch event comes back, so every screen follows the room.
    remote.command({ action: 'switch', game: key }).catch((err) => {
      console.error('[shell] switching the game failed', err);
      noticeEl.textContent = '切換遊戲失敗，請稍後再試。';
      noticeEl.hidden = false;
    });
  }

  function markTabRoles() {
    const viewer = remote.role !== 'host';
    for (const button of tabsEl.querySelectorAll('.tab:not(:disabled)')) {
      if (viewer) {
        button.setAttribute('aria-disabled', 'true');
        button.title = VIEWER_TAB_TITLE;
      } else {
        button.removeAttribute('aria-disabled');
        button.removeAttribute('title');
      }
    }
  }

  // The room ended (summary) or does not exist (null): hide the games and say so.
  function showRoomOver(summary) {
    if (roomOver && !summary) return;
    roomOver = true;
    for (const frame of frames.values()) frame.iframe.hidden = true;
    noticeEl.hidden = true;
    const box = document.createElement('div');
    box.className = 'summary';
    const heading = document.createElement('h2');
    heading.textContent = '房間已結束';
    box.append(heading);
    for (const game of (summary && summary.games) || []) {
      const section = document.createElement('section');
      const title = document.createElement('h3');
      title.textContent = `${game.title}：解鎖 ${game.found} / ${game.total}`;
      section.append(title);
      if (game.top.length) {
        const list = document.createElement('ol');
        for (const row of game.top) {
          const item = document.createElement('li');
          item.textContent = `${row.name}　${row.points} 分`;
          list.append(item);
        }
        section.append(list);
      } else {
        const none = document.createElement('p');
        none.textContent = '沒有人答對';
        section.append(none);
      }
      box.append(section);
    }
    messageEl.replaceChildren(box);
    messageEl.className = 'message over';
    messageEl.hidden = false;
  }

  // 'ready' only once the page the frame shows now got its snapshot.
  function viewStateOf(key) {
    const frame = frames.get(key);
    if (!frame || frame.view !== viewOf(key)) return 'pending';
    return frame.viewState;
  }

  // Discord guesses go to the game on screen at the moment they arrive.
  function answer(text, author) {
    const state = viewStateOf(current);
    if (state === 'failed') return { error: 'game failed to load' };
    if (state !== 'ready') return { error: 'game is loading' };
    return room.guess(text, author);
  }

  // Whether the game on screen takes text as one answer.
  function knows(text) {
    return viewStateOf(current) === 'ready' && room.check(text);
  }

  function setDiscordStatus(text, kind) {
    discordStatus = { text, kind };
    if (current) showDiscordStatus(current);
  }

  function showDiscordStatus(key) {
    callGame(key, 'setStatus', discordStatus.text, discordStatus.kind);
  }

  // ---------- frames ----------

  function createFrame(key) {
    const game = games.get(key);
    const iframe = document.createElement('iframe');
    iframe.className = 'game-frame';
    iframe.title = game.title;
    iframe.dataset.game = key;
    iframe.src = game.path;
    const frame = { iframe, loaded: false, view: null, viewState: 'pending', unsubscribe: null, pageFailed: false };
    // Fires again whenever the game reloads itself (for example its own restart button).
    iframe.addEventListener('load', () => onFrameLoad(key));
    frames.set(key, frame);
    stageEl.append(iframe);
    return frame;
  }

  function onFrameLoad(key) {
    const frame = frames.get(key);
    frame.loaded = true;
    detachView(frame);
    const view = viewOf(key);
    if (view) attachView(key, frame, view);
    else console.error(`[shell] ${key} has no gameView; Discord guesses get "game is loading"`);
    if (key === current) {
      callGame(key, 'setActive', true);
      showDiscordStatus(key);
    } else {
      callGame(key, 'setActive', false);
    }
    refreshStage();
  }

  // ---------- shell states ----------

  function showMessage(text, kind) {
    messageEl.textContent = text;
    messageEl.className = kind ? `message ${kind}` : 'message';
    messageEl.hidden = false;
  }

  // Loading cover until the current frame has loaded, and a notice when the game cannot take guesses.
  function refreshStage() {
    if (roomOver) return;
    const frame = frames.get(current);
    if (!frame) return;
    const { title } = games.get(current);
    if (frame.loaded) messageEl.hidden = true;
    else showMessage(`「${title}」載入中…`);

    let notice = '';
    const failed = viewStateOf(current) === 'failed';
    if (remote) {
      if (frame.loaded && !viewOf(current)) notice = `「${title}」沒有提供作答介面。`;
      else if (failed) notice = `「${title}」載入失敗。請重新整理頁面再試一次。`;
    } else if (frame.loaded && !viewOf(current)) {
      notice = `「${title}」沒有提供作答介面，Discord 的答案暫時送不進這個遊戲。`;
    } else if (failed) {
      notice = `「${title}」載入失敗，Discord 的答案暫時送不進這個遊戲。請重新整理頁面再試一次。`;
    }
    // When the room's data failed to load or the page failed to draw the room's state, the page may still
    // say it is loading or look playable, so only the notice is shown for that game. Every change of the
    // current frame's state and every tab switch comes through here, so the frame shows again once it
    // loads anew.
    frame.iframe.classList.toggle('failed', failed && !frame.pageFailed);
    noticeEl.textContent = notice;
    noticeEl.hidden = !notice;
  }

  // ---------- tabs ----------

  function renderTabs(list) {
    for (const game of list) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tab';
      button.dataset.game = game.key;
      button.textContent = game.title;
      if (game.ready) {
        button.addEventListener('click', () => (remote ? onRemoteTab(game.key) : select(game.key)));
      } else {
        button.disabled = true;
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = '製作中';
        button.append(' ', badge);
      }
      tabsEl.append(button);
    }
  }

  function scrollTabIntoView(button) {
    button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }

  function markCurrentTab() {
    for (const button of tabsEl.querySelectorAll('.tab')) {
      if (button.dataset.game === current) {
        button.setAttribute('aria-current', 'true');
        scrollTabIntoView(button);
      } else {
        button.removeAttribute('aria-current');
      }
    }
  }

  // The bar scrolls sideways when it is narrower than its tabs. When its width changes (window
  // resize, rotating a phone), keep the current tab in view so the viewer still sees which game is on.
  function watchTabBarWidth() {
    if (typeof ResizeObserver !== 'function') return;
    new ResizeObserver(() => {
      const button = tabsEl.querySelector('.tab[aria-current="true"]');
      if (button) scrollTabIntoView(button);
    }).observe(tabsEl);
  }

  function select(key) {
    if (key === current) return;
    const previous = current;
    current = key;
    // The room pauses the clock of the game left and runs the clock of the one shown.
    room.command({ action: 'switch', game: key });
    if (previous) callGame(previous, 'setActive', false);
    const frame = frames.get(key) || createFrame(key);
    // Show the frame first: setActive(true) focuses its input, which a hidden frame cannot take.
    for (const [k, f] of frames) f.iframe.classList.toggle('active', k === key);
    // A frame created just now gets setActive(true) from its load event instead.
    if (frame.loaded) callGame(key, 'setActive', true);
    markCurrentTab();
    if (location.hash !== `#${key}`) location.hash = `#${key}`;
    if (bridge) bridge.hello();
    if (frame.loaded) showDiscordStatus(key);
    refreshStage();
  }

  function isPlayable(key) {
    const game = games.get(key);
    return Boolean(game && game.ready);
  }

  // Back/forward and hand-edited URLs: follow a playable game, otherwise put the URL back.
  function onHashChange() {
    const key = location.hash.slice(1);
    if (isPlayable(key)) select(key);
    else if (current) history.replaceState(null, '', `#${current}`);
  }

  // ---------- start ----------

  function validEntries(list) {
    const entries = [];
    for (const entry of list) {
      const ok = entry && typeof entry.key === 'string' && entry.key && typeof entry.title === 'string'
        && typeof entry.path === 'string' && !games.has(entry.key);
      if (!ok) {
        console.error('[shell] skipping bad games.json entry', entry);
        continue;
      }
      const game = { key: entry.key, title: entry.title, path: entry.path, ready: entry.ready === true };
      games.set(game.key, game);
      entries.push(game);
    }
    return entries;
  }

  async function loadRegistry() {
    const res = await fetch(REGISTRY_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${REGISTRY_URL}: HTTP ${res.status}`);
    const list = await res.json();
    if (!Array.isArray(list)) throw new Error(`${REGISTRY_URL} is not a list`);
    return list;
  }

  async function start() {
    let list;
    try {
      list = await loadRegistry();
    } catch (err) {
      console.error('[shell] failed to load the game list', err);
      listFailed = true;
      showMessage(remote ? PUBLIC_LOAD_ERROR : `無法載入遊戲列表（${err.message}）。請確認 bot 正在執行，然後重新整理頁面。`, 'error');
      return;
    }
    const entries = validEntries(list);
    renderTabs(entries);
    const playable = entries.filter((game) => game.ready);
    if (!playable.length) {
      showMessage(entries.length ? '所有遊戲都還在製作中，目前沒有可以玩的遊戲。' : '遊戲列表是空的，目前沒有可以玩的遊戲。');
      return;
    }

    if (remote) {
      // No game key in the hash and no hashchange: the room's switch events decide the game.
      markTabRoles();
      remote.subscribe(onRemoteEvent);
      remote.onReload(onRemoteReload);
      if (remote.current) onRemoteReload();
      return;
    }

    const wanted = location.hash.slice(1);
    const first = isPlayable(wanted) ? wanted : playable[0].key;
    // Fix a missing or unplayable hash without leaving it in the history.
    if (first !== wanted) history.replaceState(null, '', `#${first}`);
    select(first);
    window.addEventListener('hashchange', onHashChange);
    try {
      bridge = GameKit.connectBridge({
        getGame: () => current, onGuess: answer, onCheck: knows, onStatus: setDiscordStatus,
      });
    } catch (err) {
      console.error('[shell] cannot start the Discord connection', err);
      setDiscordStatus('未連線（無法啟動連線）', 'off');
    }
  }

  if (remote) {
    remote.onEnded(showRoomOver);
    remote.onStatus((text, kind) => {
      // The room refused the secret (4003) and the page went on as a viewer: a reload must not try it again.
      if (hostSecret && remote.role !== 'host') {
        forgetHostSecret(publicMatch[1], storage);
        hostSecret = null;
      }
      setDiscordStatus(text, kind);
      // Before the first snapshot no game page exists to show the status, so the stage does.
      if (!remote.current && !roomOver && !listFailed) showMessage(text, kind === 'off' ? 'error' : '');
      // Closed with 4004 and no ended message: the room is gone.
      if (text === '房間已結束') showRoomOver(null);
    });
  }
  watchTabBarWidth();
  start();
})();
