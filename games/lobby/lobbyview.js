// The public lobby page: the part that needs no browser. lobbyView turns the answer of /api/lobby
// into what the page draws; server names stay plain strings, put in as text.

// Asia/Taipei is UTC+8 all year, without daylight saving time.
const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;

const twoDigits = (n) => String(n).padStart(2, '0');

/** A time as HH:mm in Taiwan. */
function taipeiTime(ms) {
  const local = new Date(ms + TAIPEI_OFFSET_MS);
  return `${twoDigits(local.getUTCHours())}:${twoDigits(local.getUTCMinutes())}`;
}

/**
 * { state: 'empty' | 'ready', rows: [{ guildName, gameTitle, progress, viewers, openedAt, url }] },
 * in the API's order (newest room first). progress is found/total of the current game, openedAt the
 * opening time as HH:mm in Taiwan. now is the page's clock; a room lives at most 12 hours, so the
 * opening time needs no date and does not depend on it.
 */
export function lobbyView(data, now) {
  const rows = data.rooms.map((room) => ({
    guildName: room.guildName,
    gameTitle: room.gameTitle,
    progress: `${room.found}/${room.total}`,
    viewers: room.viewers,
    openedAt: taipeiTime(room.createdAt),
    url: room.url,
  }));
  return { state: rows.length === 0 ? 'empty' : 'ready', rows };
}
