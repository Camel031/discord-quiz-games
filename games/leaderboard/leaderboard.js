// The cross-server leaderboard page: fetches /api/leaderboard and draws it. Four states: loading
// (only while there is no data yet), failure (with a retry button), empty and ready. Every value
// from the API goes into the page as text (textContent), never as HTML.
import { boardView, startRefresh } from './board.js';

const REFRESH_MS = 30_000;
const LOADING = '載入中…';
const EMPTY = '還沒有人上榜。';

const statusEl = document.getElementById('status');
const failureEl = document.getElementById('failure');
const updatedEl = document.getElementById('updated');
const boardsEl = document.getElementById('boards');

let data = null;
let loading = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function section(view) {
  const list = element('ol', undefined, 'rows');
  for (const row of view.rows) {
    const item = element('li');
    item.append(
      element('span', String(row.rank), 'rank'),
      element('span', row.name, 'name'),
      element('span', `${row.points} 分`, 'points'),
      element('span', `答對 ${row.correct}`, 'correct'),
    );
    list.append(item);
  }
  const node = element('section', undefined, 'board');
  node.append(element('h2', view.title), view.rows.length === 0 ? element('p', EMPTY, 'message') : list);
  return node;
}

function render() {
  const view = data === null ? null : boardView(data);
  const failed = failureEl.dataset.failed === '1';
  statusEl.hidden = !(loading && data === null) && view?.state !== 'empty';
  statusEl.className = 'message';
  if (loading && data === null) statusEl.textContent = LOADING;
  else if (view?.state === 'empty') statusEl.textContent = EMPTY;
  failureEl.hidden = !failed;
  boardsEl.replaceChildren(...(view?.state === 'ready' ? view.sections.map(section) : []));
  updatedEl.hidden = data === null;
  if (data !== null) updatedEl.textContent = `更新時間：${new Date(data.updatedAt).toLocaleTimeString('zh-TW', { hour12: false })}`;
}

async function load() {
  if (loading) return;
  loading = true;
  render();
  try {
    const res = await fetch('/api/leaderboard', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    failureEl.dataset.failed = '0';
  } catch (err) {
    console.error('[leaderboard] could not load the leaderboard:', err);
    failureEl.dataset.failed = '1';
  } finally {
    loading = false;
    render();
  }
}

document.getElementById('retry').addEventListener('click', () => {
  failureEl.dataset.failed = '0';
  load();
});
load();
startRefresh(load, { intervalMs: REFRESH_MS });
