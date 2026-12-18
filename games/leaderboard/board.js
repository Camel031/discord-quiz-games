// The cross-server leaderboard page: the parts that need no browser. boardView turns the answer of
// /api/leaderboard into what the page draws (names stay plain strings, put in as text), and
// startRefresh decides when the page asks again.

/**
 * { state: 'empty' | 'ready', sections: [{ title, rows: [{ rank, name, points, correct }] }] }.
 * Every board stays, empty ones with no rows; the state is empty only when every board is.
 */
export function boardView(data) {
  const sections = [data.total, ...data.games].map((board) => ({
    title: board.title,
    rows: board.rows.map(({ name, points, correct }, i) => ({ rank: i + 1, name, points, correct })),
  }));
  const empty = sections.every((section) => section.rows.length === 0);
  return { state: empty ? 'empty' : 'ready', sections: empty ? [] : sections };
}

/**
 * Call load every intervalMs while the tab is visible, and once when it becomes visible again.
 * doc is the document (or a stand-in with hidden and addEventListener); timer is setInterval.
 */
export function startRefresh(load, { intervalMs, doc = document, timer = setInterval }) {
  timer(() => {
    if (!doc.hidden) load();
  }, intervalMs);
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden) load();
  });
}
