// Runs SQL migrations in order, each in its own transaction, as the owner role.
//   node scripts/migrate.mjs            apply pending migrations
//   node scripts/migrate.mjs --reset    drop everything first (refused in production)
// The target database is created if it does not exist.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.MIGRATION_DATABASE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!url || !appPassword) {
  console.error('MIGRATION_DATABASE_URL and APP_DB_PASSWORD are required. Run "npm run setup" first.');
  process.exit(1);
}
const reset = process.argv.includes('--reset');
if (reset && process.env.NODE_ENV === 'production') {
  console.error('--reset is refused when NODE_ENV=production.');
  process.exit(1);
}

async function ensureDatabase() {
  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.slice(1));
  if (!/^[a-z_][a-z0-9_]*$/.test(dbName)) throw new Error(`Unsafe database name: ${dbName}`);
  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (found.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${dbName}`);
      console.log(`Created database ${dbName}`);
    }
  } finally {
    await admin.end();
  }
}

async function main() {
  await ensureDatabase();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    if (reset) {
      await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      console.log('Schema reset.');
    }
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = readdirSync(join(here, '..', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = readFileSync(join(here, '..', 'migrations', file), 'utf8');
      await client.query('BEGIN');
      try {
        // Makes the application role's password available to the migration without writing it to SQL.
        await client.query("SELECT set_config('pm.app_password', $1, true)", [appPassword]);
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`Applied ${file}`);
        count += 1;
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    // Tables added by later migrations get the same grants.
    await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pm_app');
    await client.query('REVOKE ALL ON schema_migrations FROM pm_app');
    await client.query('REVOKE UPDATE, DELETE ON audit_logs, maintenance_status_history, payment_transactions FROM pm_app');
    console.log(count === 0 ? 'Database is up to date.' : `Applied ${count} migration(s).`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
