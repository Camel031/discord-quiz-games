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
