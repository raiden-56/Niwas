import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/lib/auth';
import { APP_NAME } from '@/components/ui/Page';
// Typefaces are bundled with the app (no request leaves the site), with the Latin Extended subset that carries the rupee sign.
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist-mono/index.css';
import '@fontsource-variable/newsreader/opsz.css';
import './globals.css';

export const metadata: Metadata = {
  title: APP_NAME,
  description: 'Rent, leases and maintenance for owners, property managers, tenants and vendors.',
  // A signed-in working tool: nothing here is meant for search engines.
  robots: { index: false, follow: false },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f6f6f3',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
