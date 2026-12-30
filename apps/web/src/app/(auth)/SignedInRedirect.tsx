'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { takeReturnPath, useAuth } from '@/lib/auth';
import { routes, safeInternalPath } from '@/lib/routes';

/**
 * Sends a visitor who already has a session (restored from the refresh cookie, or just signed in)
 * on to the app: back to the page they first asked for, or to their home page.
 */
export function SignedInRedirect() {
  const { status } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (status === 'authenticated') {
      router.replace(safeInternalPath(takeReturnPath()) ?? routes.home);
    }
  }, [status, router]);
  return null;
}
