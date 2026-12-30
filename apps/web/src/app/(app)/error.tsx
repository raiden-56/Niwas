'use client';

import { useEffect } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/States';

/** Catches an unexpected failure on any signed-in screen and keeps the navigation usable. */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // Only the error's name: messages can carry details that do not belong in a console.
    console.error('Screen error:', error instanceof Error ? error.name : 'unknown');
  }, [error]);

  return (
    <div role="alert">
      <title>Something went wrong</title>
      <EmptyState
        title="Something went wrong on this screen"
        action={
          <div className="cluster">
            <Button variant="primary" onClick={() => retry()}>
              Try again
            </Button>
            <ButtonLink href="/">Go to your home page</ButtonLink>
          </div>
        }
      >
        <p>The rest of the app is still working. Nothing you entered has been sent twice.</p>
      </EmptyState>
    </div>
  );
}
