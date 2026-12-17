// The cross-server leaderboard page: the pure part. boardView turns the answer of /api/leaderboard
// into what the page draws; names stay plain strings, and the page puts them in as text.

/** { state: 'empty' | 'ready', sections: [{ title, rows: [{ rank, name, points, correct }] }] }; boards without rows are left out. */
export function boardView(data) {
  const boards = [data.total, ...data.games];
  const sections = boards
    .filter((board) => board.rows.length > 0)
    .map((board) => ({
      title: board.title,
      rows: board.rows.map(({ name, points, correct }, i) => ({ rank: i + 1, name, points, correct })),
    }));
  return { state: sections.length === 0 ? 'empty' : 'ready', sections };
}