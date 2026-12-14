// The owner's admin page: open rooms, the block list, room history and usage. Each section has its
// own loading, error, empty and ready states. Every value from the API goes into the page as text
// (textContent or text nodes), never as HTML.
import {
  REASON_MAX_CHARS,
  blocklistView,
  historyView,
  idError,
  reasonError,
  roomsView,
  usageView,
} from './adminview.js';

const REFRESH_MS = 30_000; // open rooms and usage
const LOADING = '載入中…';
const LOAD_FAILED = '載入失敗，請稍後再試。';
const BUSY = '處理中…';
const ACTION_FAILED = '操作失敗，請稍後再試。';

class ApiError extends Error {
  constructor(status, code) {
    super(`HTTP ${status}${code ? ` ${code}` : ''}`);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const init = { method, cache: 'no-store', headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  // An expired Access session gets the plain 404 page, which is not JSON.
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiError(res.status, data?.error);
  return data;
}

/** An element with text content, a class and attributes; children are nodes or strings (as text). */
function el(tag, { text, className, ...attrs } = {}, children = []) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function button(text, onClick, { className, disabled = false } = {}) {
  const node = el('button', { type: 'button', text, className });
  node.disabled = disabled;
  node.addEventListener('click', onClick);
  return node;
}

const idText = (value) => el('span', { className: 'id', text: value });

/** A table that stacks into labelled lines on a narrow screen; cells are strings or nodes. */
function table(columns, rows) {
  const head = el('thead', {}, [el('tr', {}, columns.map((name) => el('th', { scope: 'col', text: name })))]);
  const body = el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((cell, i) => el('td', { 'data-label': columns[i] }, [cell])))));
  return el('table', { className: 'stack' }, [head, body]);
}

/**
 * One section of the page. state.data is the last good answer; a failed load keeps it on screen
 * under the error. busy holds the keys of row actions in progress, so a redraw keeps their buttons
 * disabled.
 */
function createSection(id, { view, empty, draw }) {
  const root = document.getElementById(id);
  const message = root.querySelector('.section-message');
  const alert = root.querySelector('.section-alert');
  const body = root.querySelector('.section-body');
  const state = { data: null, loading: false, failedTask: null, queued: null, notice: '', busy: new Set() };

  function render() {
    const model = state.data === null ? null : view(state.data);
    message.className = 'section-message message';
    if (state.failedTask !== null) {
      message.className = 'section-message message error';
      const task = state.failedTask;
      message.replaceChildren(LOAD_FAILED, ' ', button('重試', () => run(task)));
    } else if (model === null) {
      // Loading is only shown while there is nothing else to show.
      message.replaceChildren(LOADING);
    } else if (model.state === 'empty') {
      message.replaceChildren(empty);
    } else {
      message.replaceChildren();
    }
    message.hidden = message.childNodes.length === 0;
    alert.textContent = state.notice;
    alert.hidden = state.notice === '';
    if (model === null || model.state === 'empty') body.replaceChildren();
    else draw(body, model, section);
  }

  /** Run a load: task gets the current data and returns the new data. */
  async function run(task, { queue = false } = {}) {
    if (state.loading) {
      if (queue) state.queued = task;
      return;
    }
    state.loading = true;
    state.failedTask = null;
    render();
    try {
      state.data = await task(state.data);
    } catch (err) {
      console.error(`[admin] loading ${id} failed`, err);
      state.failedTask = task;
    } finally {
      state.loading = false;
      render();
    }
    if (state.queued !== null) {
      const next = state.queued;
      state.queued = null;
      await run(next);
    }
  }

  /** A change made from this section; failureText(err) is the message shown when it fails. */
  async function act(key, request, failureText = () => ACTION_FAILED) {
    state.busy.add(key);
    state.notice = '';
    render();
    try {
      await request();
      return true;
    } catch (err) {
      console.error(`[admin] an action in ${id} failed`, err);
      state.notice = failureText(err);
      return false;
    } finally {
      state.busy.delete(key);
      render();
    }
  }

  const section = { state, render, run, act };
  return section;
}

/** A row button that turns into the busy text while its action runs. */
const rowButton = (section, key, text, onClick) =>
  section.state.busy.has(key) ? button(BUSY, () => {}, { className: 'danger', disabled: true }) : button(text, onClick, { className: 'danger' });

// ---------- open rooms ----------

const rooms = createSection('rooms', {
  view: roomsView,
  empty: '目前沒有開著的房間。',
  draw(body, model, section) {
    body.replaceChildren(table(
      ['房間碼', '伺服器', '頻道', '遊戲', '觀眾', '開場時間', '操作'],
      model.rows.map((row) => [
        idText(row.code),
        idText(row.guildId),
        idText(row.channelId),
        row.error ? el('span', { className: 'error', text: row.game }) : row.game,
        row.viewers,
        row.openedAt,
        rowButton(section, row.code, '強制結束', () => endRoom(row.code)),
      ]),
    ));
  },
});
const loadRooms = (options) => rooms.run(() => api('/admin/api/rooms'), options);

function endFailure(err) {
  if (err.status === 404) return '這個房間已經結束了。';
  if (err.status === 500) return '結束房間時發生錯誤，請稍後重新整理確認房間是否已經結束。';
  return ACTION_FAILED;
}

async function endRoom(code) {
  if (!confirm(`確定要結束房間 ${code}？觀眾會立刻斷線，成績照常貼到 Discord。`)) return;
  await rooms.act(code, () => api(`/admin/api/rooms/${encodeURIComponent(code)}/end`, { method: 'POST', body: {} }), endFailure);
  loadRooms({ queue: true });
  loadUsage({ queue: true });
  loadHistory({ queue: true });
}

// ---------- block list ----------

const blocklist = createSection('blocklist', {
  view: blocklistView,
  empty: '封鎖名單是空的。',
  draw(body, model, section) {
    const guilds = model.guilds.length === 0
      ? el('p', { className: 'message', text: '沒有封鎖的伺服器。' })
      : table(['伺服器 ID', '開場', '原因', '封鎖時間', '操作'], model.guilds.map((g) => [
        idText(g.guildId), g.noStart, g.reason, g.createdAt,
        rowButton(section, `guild:${g.guildId}`, '解除封鎖', () => unblock('guilds', g.guildId)),
      ]));
    const users = model.users.length === 0
      ? el('p', { className: 'message', text: '沒有封鎖的使用者。' })
      : table(['使用者 ID', '原因', '封鎖時間', '操作'], model.users.map((u) => [
        idText(u.userId), u.reason, u.createdAt,
        rowButton(section, `user:${u.userId}`, '解除封鎖', () => unblock('users', u.userId)),
      ]));
    body.replaceChildren(el('h3', { text: '伺服器' }), guilds, el('h3', { text: '使用者' }), users);
  },
});
const loadBlocklist = (options) => blocklist.run(() => api('/admin/api/blocklist'), options);

async function unblock(kind, id) {
  const what = kind === 'guilds' ? '伺服器' : '使用者';
  if (!confirm(`確定要解除${what} ${id} 的封鎖？`)) return;
  const key = `${kind === 'guilds' ? 'guild' : 'user'}:${id}`;
  if (await blocklist.act(key, () => api(`/admin/api/blocklist/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' }))) {
    loadBlocklist({ queue: true });
  }
}

function showFieldError(input, text) {
  const error = document.getElementById(input.getAttribute('aria-describedby'));
  error.textContent = text;
  error.hidden = text === '';
  input.setAttribute('aria-invalid', text === '' ? 'false' : 'true');
}

/** A block form: the ID and reason are checked in the page and not sent while they are wrong. */
function wireBlockForm(form, { kind, body }) {
  const idInput = form.elements.namedItem('id');
  const reasonInput = form.elements.namedItem('reason');
  const submit = form.querySelector('button[type="submit"]');
  reasonInput.maxLength = REASON_MAX_CHARS;
  for (const input of [idInput, reasonInput]) input.addEventListener('input', () => showFieldError(input, ''));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const checks = [[idInput, idError(idInput.value)], [reasonInput, reasonError(reasonInput.value.trim())]];
    for (const [input, text] of checks) showFieldError(input, text);
    const wrong = checks.find(([, text]) => text !== '');
    if (wrong) {
      wrong[0].focus();
      return;
    }
    const label = submit.textContent;
    submit.disabled = true;
    submit.textContent = BUSY;
    const sent = await blocklist.act(`add:${kind}`, () =>
      api(`/admin/api/blocklist/${kind}`, { method: 'POST', body: body(form, idInput.value.trim(), reasonInput.value.trim()) }));
    submit.disabled = false;
    submit.textContent = label;
    if (sent) {
      form.reset();
      loadBlocklist({ queue: true });
    }
  });
}

wireBlockForm(document.getElementById('block-guild'), {
  kind: 'guilds',
  body: (form, guildId, reason) => ({ guildId, noStart: form.elements.namedItem('noStart').checked, reason }),
});
wireBlockForm(document.getElementById('block-user'), {
  kind: 'users',
  body: (form, userId, reason) => ({ userId, reason }),
});

// ---------- room history ----------

const history = createSection('history', {
  view: historyView,
  empty: '還沒有房間紀錄。',
  draw(body, model, section) {
    const list = table(
      ['房間碼', '伺服器', '頻道', '開場者', '開場時間', '結束時間'],
      model.rows.map((row) => [
        idText(row.code),
        idText(row.guildId),
        idText(row.channelId),
        row.hostDeleted ? el('span', { className: 'muted', text: row.host }) : idText(row.host),
        row.createdAt,
        row.endedAt,
      ]),
    );
    const loading = section.state.loading;
    const more = model.more ? [el('p', { className: 'more' }, [button(loading ? LOADING : '載入更多', loadMore, { disabled: loading })])] : [];
    body.replaceChildren(list, ...more);
  },
});
const loadHistory = (options) => history.run(() => api('/admin/api/history'), options);

function loadMore() {
  history.run(async (data) => {
    const page = await api(`/admin/api/history?before=${encodeURIComponent(data.next)}`);
    return { rooms: [...data.rooms, ...page.rooms], next: page.next };
  });
}

// ---------- usage ----------

const usage = createSection('usage', {
  view: usageView,
  empty: '今天還沒有房間，Gateway 也沒有連線。',
  draw(body, model) {
    const numbers = el('dl', { className: 'numbers' }, [
      el('div', {}, [el('dt', { text: '今天開的房間（台灣時間）' }), el('dd', { text: model.roomsToday })]),
      el('div', {}, [el('dt', { text: '開著的房間' }), el('dd', { text: model.openRooms })]),
    ]);
    const gateway = table(
      ['Shard', '連線', '頻道數', 'Identify 次數（UTC 今天）', '停止原因'],
      model.gateway.map((g) => {
        const cells = [g.shard, g.connection, g.channels, g.identifies, g.stopped];
        return g.error ? cells.map((text) => el('span', { className: 'error', text })) : cells;
      }),
    );
    body.replaceChildren(numbers, el('h3', { text: 'Gateway' }), gateway);
  },
});
const loadUsage = (options) => usage.run(() => api('/admin/api/usage'), options);

// ---------- start ----------

loadRooms();
loadBlocklist();
loadHistory();
loadUsage();

// Open rooms and usage change on their own; a hidden tab skips the refresh and catches up when shown.
function refreshLive() {
  if (document.hidden) return;
  loadRooms();
  loadUsage();
}
setInterval(refreshLive, REFRESH_MS);
document.addEventListener('visibilitychange', refreshLive);
