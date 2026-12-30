import fs from 'node:fs';
import path from 'node:path';
import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

/**
 * The browser only ever talks to this app's own origin. Everything under /api is forwarded to the
 * API server, which is what lets the httpOnly refresh cookie (scoped to /api/v1/auth) work.
 *
 * API_ORIGIN is read when the config is loaded: at `next dev` start-up, and at `next build` time
 * for production (rewrites are written into the build's routes manifest).
 */
const apiOrigin = (process.env.API_ORIGIN ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');

function contentSecurityPolicy(isDev: boolean): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // The App Router bootstraps hydration with small inline scripts, so without per-request nonces
    // 'unsafe-inline' is needed. React's dev tooling also needs eval; production never gets it.
    'script-src': ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'blob:', 'data:'],
    'font-src': ["'self'"],
    // Hot reload uses a websocket on the dev server's own host.
    'connect-src': ["'self'", ...(isDev ? ['ws://localhost:*', 'ws://127.0.0.1:*'] : [])],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}

const permissionsPolicy = [
  'accelerometer=()',
  'autoplay=()',
  'camera=()',
  'display-capture=()',
  'geolocation=()',
  'gyroscope=()',
  'magnetometer=()',
  'microphone=()',
  'payment=()',
  'usb=()',
].join(', ');

/**
 * The read-only demo (`npm run demo:build`): the whole app written out as plain files that any
 * static host can serve, GitHub Pages included. It has no server, so there is nothing to forward
 * requests to and no response headers to set; `src/lib/demo.ts` answers the app's requests from
 * recorded sample data instead.
 */
function demoConfig(): NextConfig {
  let recordedAt = '';
  try {
    recordedAt = (JSON.parse(fs.readFileSync(path.join(process.cwd(), 'demo-data', 'meta.json'), 'utf8')) as { captured_at?: string }).captured_at ?? '';
  } catch {
    // demo-params.ts explains what is missing when the build reaches the first record page.
  }
  return {
    reactStrictMode: true,
    poweredByHeader: false,
    agentRules: false,
    experimental: { agentUpgrade: false },
    output: 'export',
    // Each page becomes folder/index.html, which every static host serves without extra rules.
    trailingSlash: true,
    // The folder the site is served from, for example "/Niwas". Leave unset to serve from the root.
    basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
    images: { unoptimized: true },
    env: { NEXT_PUBLIC_DEMO_NOW: recordedAt },
  };
}

export default function config(phase: string): NextConfig {
  if (process.env.NEXT_PUBLIC_DEMO_MODE === '1') return demoConfig();

  const isDev = phase === PHASE_DEVELOPMENT_SERVER;

  return {
    reactStrictMode: true,
    poweredByHeader: false,
    // The dev server accepts localhost by default; allow the loopback address too.
    allowedDevOrigins: ['127.0.0.1'],
    // `next dev` otherwise writes an AGENTS.md into this folder on every start. Nobody asked for
    // that file here; remove these two lines to get Next.js's default behaviour back.
    agentRules: false,
    experimental: { agentUpgrade: false },

    async rewrites() {
      return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
    },

    async headers() {
      return [
        {
          source: '/:path*',
          headers: [
            { key: 'Content-Security-Policy', value: contentSecurityPolicy(isDev) },
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
            { key: 'X-Frame-Options', value: 'DENY' },
            { key: 'Permissions-Policy', value: permissionsPolicy },
          ],
        },
      ];
    },
  };
}
