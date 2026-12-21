import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from './db.js';
import { loadEnv } from '../config/env.js';

export async function runMigrations(
  db: Database,
  migrationsDir?: string
): Promise<string[]> {
  const dir =
    migrationsDir ??
    resolve(fileURLToPath(import.meta.url), '../../../migrations');

  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(dir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const appliedRes = await db.query<{ filename: string }>(
    'SELECT filename FROM schema_migrations'
  );
  const applied = new Set(appliedRes.rows.map((r) => r.filename));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }
    const sql = await readFile(join(dir, file), 'utf8');
    await db.withTransaction(async (client) => {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename) VALUES ($1)',
        [file]
      );
    });
    newlyApplied.push(file);
  }

  return newlyApplied;
}

const isEntrypoint =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const env = loadEnv();
  const db = new Database(env.DATABASE_URL);
  runMigrations(db)
    .then((applied) => {
      console.log('Migrations complete:', applied);
      return db.close();
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}
