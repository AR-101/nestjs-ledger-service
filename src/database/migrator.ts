import { promises as fs } from 'fs';
import * as path from 'path';
import { Pool, PoolClient } from 'pg';

/**
 * Minimal forward-only migration runner.
 *
 * Every `*.sql` file in the migrations directory is applied once, in filename order,
 * inside its own transaction. Applied versions are recorded in `schema_migrations`,
 * so running this again is a no-op.
 */
export const MIGRATIONS_TABLE = 'schema_migrations';

export function migrationsDirectory(): string {
  return process.env.MIGRATIONS_DIR ?? path.join(__dirname, '..', '..', 'migrations');
}

export async function listMigrationFiles(directory = migrationsDirectory()): Promise<string[]> {
  const entries = await fs.readdir(directory);
  return entries.filter((name) => name.endsWith('.sql')).sort();
}

async function ensureMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
      version    text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export async function runMigrations(pool: Pool, directory = migrationsDirectory()): Promise<string[]> {
  const files = await listMigrationFiles(directory);
  const applied: string[] = [];

  const bootstrap = await pool.connect();
  try {
    await ensureMigrationsTable(bootstrap);
  } finally {
    bootstrap.release();
  }

  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT 1 FROM ${MIGRATIONS_TABLE} WHERE version = $1`,
        [version],
      );
      if (existing.rowCount === 0) {
        const sql = await fs.readFile(path.join(directory, file), 'utf8');
        await client.query(sql);
        await client.query(`INSERT INTO ${MIGRATIONS_TABLE} (version) VALUES ($1)`, [version]);
        await client.query('COMMIT');
        applied.push(version);
      } else {
        await client.query('COMMIT');
      }
    } catch (error) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
    } finally {
      client.release();
    }
  }

  return applied;
}
