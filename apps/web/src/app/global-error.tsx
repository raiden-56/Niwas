'use client';

import { useEffect } from 'react';
import './globals.css';
import styles from './standalone.module.css';

/** Last-resort screen when the root layout itself fails. It replaces the whole document. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // Only the error's name: messages can carry details that do not belong in a console.
    console.error('Application error:', error instanceof Error ? error.name : 'unknown');
  }, [error]);

  return (
    <html lang="en-IN">
      <body>
        <main className={styles.page}>
          <title>Something went wrong</title>
          <div className={styles.box} role="alert">
            <h1>Something went wrong</h1>
            <p className={styles.text}>The app hit an unexpected problem. Nothing you entered has been sent twice. Try again, and if it keeps happening, reload the page.</p>
            <p>
              <button type="button" className={styles.button} onClick={() => retry()}>
                Try again
              </button>
            </p>
          </div>
        </main>
      </body>
    </html>
  );
}
