import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export type ProcessRole = 'all' | 'api' | 'worker' | 'scheduler';

export interface Config {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  webUrl: string;
  apiPublicUrl: string;
  processRole: ProcessRole;
  databaseUrl: string;
  jwtSecret: string;
  otpPepper: string;
  fileUrlSecret: string;
  paymentGateway: 'sandbox';
  sandboxWebhookSecret: string;
  devExposeOtp: boolean;
  fileStorageDir: string;
  repoRoot: string;
}

let cached: Config | null = null;

function required(name: string, minLength = 1): string {
  const value = process.env[name];
  if (!value || value.length < minLength) {
    throw new Error(`Environment variable ${name} is missing or too short. Run "npm run setup" at the repository root.`);
  }
  return value;
}

/** Loads configuration once. Variables already set in the environment win over the .env file. */
export function config(): Config {
  if (cached) return cached;
  // dist/config.js -> apps/api/dist -> repository root is three levels up.
  const repoRoot = join(import.meta.dirname, '..', '..', '..');
  const envFile = join(repoRoot, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';
  const paymentGateway = process.env.PAYMENT_GATEWAY ?? 'sandbox';
  const devExposeOtp = process.env.DEV_EXPOSE_OTP === 'true';
  const role = (process.env.PROCESS_ROLE ?? 'all') as ProcessRole;

  if (!['all', 'api', 'worker', 'scheduler'].includes(role)) throw new Error(`Unknown PROCESS_ROLE: ${role}`);
  if (paymentGateway !== 'sandbox') throw new Error(`Unknown PAYMENT_GATEWAY: ${paymentGateway}. Only "sandbox" exists in this build.`);
  // Development aids must never run in production.
  if (isProduction && paymentGateway === 'sandbox') throw new Error('The sandbox payment gateway is refused when NODE_ENV=production.');
  if (isProduction && devExposeOtp) throw new Error('DEV_EXPOSE_OTP is refused when NODE_ENV=production.');

  const storage = process.env.FILE_STORAGE_DIR ?? './var/files';
  cached = {
    nodeEnv,
    isProduction,
    port: Number(process.env.PORT ?? 4000),
    webUrl: (process.env.WEB_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
    apiPublicUrl: (process.env.API_PUBLIC_URL ?? 'http://localhost:4000').replace(/\/$/, ''),
    processRole: role,
    databaseUrl: required('DATABASE_URL'),
    jwtSecret: required('JWT_SECRET', 32),
    otpPepper: required('OTP_PEPPER', 32),
    fileUrlSecret: required('FILE_URL_SECRET', 32),
    paymentGateway: 'sandbox',
    sandboxWebhookSecret: required('SANDBOX_WEBHOOK_SECRET', 32),
    devExposeOtp,
    fileStorageDir: isAbsolute(storage) ? storage : join(repoRoot, storage),
    repoRoot,
  };
  return cached;
}

export const runsApi = () => ['all', 'api'].includes(config().processRole);
export const runsWorker = () => ['all', 'worker'].includes(config().processRole);
export const runsScheduler = () => ['all', 'scheduler'].includes(config().processRole);
