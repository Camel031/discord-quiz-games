// Pure view models of the admin page (admin.js draws them). Each view returns
// { state: 'empty' } or { state: 'ready', ... } with every value already turned into display text;
// admin.js puts that text into the page as text, never as HTML.

// The same checks as worker/admin.js: Discord IDs are 17 to 20 digits, and a block reason has at
// most ADMIN_REASON_MAX_CHARS (worker/limits.js) characters.
const ID_PATTERN = /^\d{17,20}$/;
export const REASON_MAX_CHARS = 200;

// The ready games of games/shell/games.json.
export const GAME_TITLES = { universities: '全台大專校院', livehouses: '全台 live house', festivals: '全台音樂祭' };

// Taiwan keeps UTC+8 all year.
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
const UNREADABLE = '無法讀取';

const pad = (n) => String(n).padStart(2, '0');

/** A time in milliseconds as Taipei time, YYYY-MM-DD HH:mm. */
export function formatTime(ms) {
  const t = new Date(ms + TAIPEI_OFFSET_MS);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/** The error to show beside an ID field, or '' when the (trimmed) ID is valid. */
export const idError = (value) => (ID_PATTERN.test(value.trim()) ? '' : 'ID 要是 17 到 20 位數字。');

/** The error to show beside a reason field, or '' when it is short enough. */
export const reasonError = (value) => ([...value].length <= REASON_MAX_CHARS ? '' : `原因最多 ${REASON_MAX_CHARS} 字。`);

function gameText(room) {
  if (room.error) return UNREADABLE;
  // No game: the room's object is not open (it is still ending, or it never opened).
  if (room.game === null) return '未開啟';
  return GAME_TITLES[room.game] ?? room.game;
}

export function roomsView({ rooms }) {
  if (rooms.length === 0) return { state: 'empty' };
  return {
    state: 'ready',
    rows: rooms.map((room) => ({
      code: room.code,
      guildId: room.guildId,
      channelId: room.channelId,
      game: gameText(room),
      viewers: room.error ? UNREADABLE : String(room.viewers),
      openedAt: formatTime(room.openedAt),
      error: room.error === true,
    })),
  };
}

export function blocklistView({ guilds, users }) {
  if (guilds.length === 0 && users.length === 0) return { state: 'empty' };
  const reasonText = (reason) => (reason === '' ? '（未填）' : reason);
  return {
    state: 'ready',
    guilds: guilds.map((g) => ({
      guildId: g.guildId,
      noStart: g.noStart ? '不能開場' : '仍可開場',
      reason: reasonText(g.reason),
      createdAt: formatTime(g.createdAt),
    })),
    users: users.map((u) => ({ userId: u.userId, reason: reasonText(u.reason), createdAt: formatTime(u.createdAt) })),
  };
}

export function historyView({ rooms, next }) {
  if (rooms.length === 0) return { state: 'empty' };
  return {
    state: 'ready',
    rows: rooms.map((room) => ({
      code: room.code,
      guildId: room.guildId,
      channelId: room.channelId,
      // /profile delete empties the host's ID.
      host: room.hostUserId === '' ? '已刪除' : room.hostUserId,
      hostDeleted: room.hostUserId === '',
      createdAt: formatTime(room.createdAt),
      endedAt: room.endedAt === null ? '進行中' : formatTime(room.endedAt),
    })),
    more: next !== null,
  };
}

function stoppedText(stopped) {
  if (stopped === null) return '無';
  if (stopped === 'identify-cap') return '今天的 Identify 次數已用完';
  return `close code ${stopped}`;
}

const isIdle = (g) => !g.error && !g.connected && g.channels === 0 && g.identifiesToday === 0 && g.stopped === null;

/** Empty on a quiet day: no room today, none open, and every Gateway shard idle. */
export function usageView({ roomsToday, openRooms, gateway }) {
  if (roomsToday === 0 && openRooms === 0 && gateway.every(isIdle)) return { state: 'empty' };
  return {
    state: 'ready',
    roomsToday: String(roomsToday),
    openRooms: String(openRooms),
    gateway: gateway.map((g) =>
      g.error
        ? { shard: String(g.shard), connection: UNREADABLE, channels: UNREADABLE, identifies: UNREADABLE, stopped: UNREADABLE, error: true }
        : {
          shard: String(g.shard),
          connection: g.connected ? '已連線' : '未連線',
          channels: String(g.channels),
          identifies: String(g.identifiesToday),
          stopped: stoppedText(g.stopped),
          error: false,
        }),
  };
}
