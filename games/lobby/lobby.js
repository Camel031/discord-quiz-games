// The public lobby page: fetches /api/lobby and draws it. Four states: loading (only while there is
// no data yet), failure (with a retry button), empty and ready. Every value from the API goes into
// the page as text (textContent), never as HTML; a room's url is used only as its link's href.
import { startRefresh } from '../leaderboard/board.js';
import { lobbyView } from './lobbyview.js';

const REFRESH_MS = 30_000;
const LOADING = '載入中…';
const EMPTY = '目前沒有公開的房間。';
// A row's fields as [class, label, key]. The labels show on narrow screens; on wide ones the
// column heads show instead and the labels are only read out.
const FIELDS = [
  ['server', '伺服器', 'guildName'],
  ['game', '遊戲', 'gameTitle'],
  ['progress', '進度', 'progress'],
  ['viewers', '觀眾', 'viewers'],
  ['opened', '開場時間', 'openedAt'],
];

const statusEl = document.getElementById('status');
const failureEl = document.getElementById('failure');
const roomsEl = document.getElementById('rooms');
const listEl = document.getElementById('list');

let data = null;
let loading = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// The whole row is one link to the room's viewer page.
function roomItem(row) {
  const link = element('a', undefined, 'room');
  link.href = row.url;
  for (const [className, label, key] of FIELDS) {
    const cell = element('span', undefined, `cell ${className}`);
    cell.append(element('span', label, 'label'), element('span', String(row[key]), 'value'));
    link.append(cell);
  }
  const item = element('li');
  item.append(link);
  return item;
}

function render() {
  const view = data === null ? null : lobbyView(data, Date.now());
  const failed = failureEl.dataset.failed === '1';
  statusEl.hidden = !(loading && data === null) && view?.state !== 'empty';
  if (loading && data === null) statusEl.textContent = LOADING;
  else if (view?.state === 'empty') statusEl.textContent = EMPTY;
  failureEl.hidden = !failed;
  roomsEl.hidden = view?.state !== 'ready';
  // A refresh keeps the keyboard focus on the same room.
  const focused = listEl.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
  listEl.replaceChildren(...(view?.state === 'ready' ? view.rows.map(roomItem) : []));
  if (focused !== null) [...listEl.querySelectorAll('a')].find((a) => a.getAttribute('href') === focused)?.focus();
}

async function load() {
  if (loading) return;
  loading = true;
  render();
  try {
    const res = await fetch('/api/lobby', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.rooms)) throw new Error('the answer has no room list');
    data = body;
    failureEl.dataset.failed = '0';
  } catch (err) {
    console.error('[lobby] could not load the lobby:', err);
    failureEl.dataset.failed = '1';
  } finally {
    loading = false;
    render();
  }
}

const retryEl = document.getElementById('retry');
retryEl.addEventListener('click', async () => {
  failureEl.dataset.failed = '0';
  await load();
  // The button is hidden while loading; when the retry fails too, the keyboard focus goes back to it.
  if (!failureEl.hidden) retryEl.focus();
});
load();
startRefresh(load, { intervalMs: REFRESH_MS });
