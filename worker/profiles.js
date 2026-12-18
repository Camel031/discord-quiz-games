/** Players' choice to appear on the cross-server leaderboard (profiles), and their global scores. */

// Under D1's 100 bound parameters per statement.
const IDS_PER_QUERY = 90;

/** Store whether the player is public and the name to show; the later call replaces the earlier. */
export async function setProfile(db, userId, { isPublic, displayName }, now) {
  await db
    .prepare(
      'INSERT INTO profiles (user_id, public, display_name, updated_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT (user_id) DO UPDATE SET public = excluded.public, display_name = excluded.display_name, ' +
        'updated_at = excluded.updated_at',
    )
    .bind(userId, isPublic ? 1 : 0, displayName, now)
    .run();
}

/** The subset of userIds whose profile is public. */
export async function getPublicUserIds(db, userIds) {
  const unique = [...new Set(userIds)];
  const found = new Set();
  for (let i = 0; i < unique.length; i += IDS_PER_QUERY) {
    const chunk = unique.slice(i, i + IDS_PER_QUERY);
    const marks = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`SELECT user_id FROM profiles WHERE public = 1 AND user_id IN (${marks})`)
      .bind(...chunk)
      .all();
    for (const row of results) found.add(row.user_id);
  }
  return found;
}

/** Delete one player's profile, global scores and totals, in one transaction. */
export async function deleteProfileData(db, userId) {
  await db.batch([
    db.prepare('DELETE FROM profiles WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM global_scores WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM global_totals WHERE user_id = ?').bind(userId),
  ]);
}
