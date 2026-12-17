const migrations = import.meta.glob('../../migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Apply every migration file, in file name order, to a D1 database. */
export async function applySchema(db) {
  const statements = Object.keys(migrations)
    .sort()
    .flatMap((path) => migrations[path].split(';'))
    .map((sql) => sql.trim())
    .filter((sql) => sql.length > 0);
  await db.batch(statements.map((sql) => db.prepare(sql)));
}

/** Poll check until it returns something truthy, for state that changes without an event to wait on. */
export async function waitFor(check, waitMs = 3000) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
