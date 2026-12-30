// Generates a local .env with random secrets. Never overwrites an existing file.
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, '.env');

if (existsSync(envPath)) {
  console.log('.env already exists; leaving it untouched.');
  process.exit(0);
}

const secret = (bytes = 32) => randomBytes(bytes).toString('hex');
const pgPassword = secret(18);
const appPassword = secret(18);
const port = process.env.POSTGRES_PORT ?? '55432';

const lines = [
  'NODE_ENV=development',
  'PORT=4000',
  'WEB_URL=http://localhost:3000',
  'API_PUBLIC_URL=http://localhost:4000',
  'PROCESS_ROLE=all',
  `POSTGRES_PORT=${port}`,
  `POSTGRES_PASSWORD=${pgPassword}`,
  `APP_DB_PASSWORD=${appPassword}`,
  `MIGRATION_DATABASE_URL=postgres://pm_owner:${pgPassword}@127.0.0.1:${port}/property_management`,
  `DATABASE_URL=postgres://pm_app:${appPassword}@127.0.0.1:${port}/property_management`,
  `JWT_SECRET=${secret()}`,
  `OTP_PEPPER=${secret()}`,
  `FILE_URL_SECRET=${secret()}`,
  'PAYMENT_GATEWAY=sandbox',
  `SANDBOX_WEBHOOK_SECRET=${secret()}`,
  'DEV_EXPOSE_OTP=true',
  'FILE_STORAGE_DIR=./var/files',
  '',
];

writeFileSync(envPath, lines.join('\n'), { mode: 0o600 });
console.log('Created .env with freshly generated secrets.');
