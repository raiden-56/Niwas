'use client';

import type { ReactNode } from 'react';
import { ApiError, errorMessage } from '@/lib/api';
import type { ListState, QueryState } from '@/lib/query';
import { Button } from './Button';
import styles from './States.module.css';

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className={styles.loading} role="status">
      {label}
    </p>
  );
}

/** Says what went wrong, in the API's own words, and offers to try again. */
export function ErrorState({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  const notFound = error instanceof ApiError && error.isNotFound;
  return (
    <div className={styles.state} role="alert">
      <p className={styles.stateTitle}>{title ?? (notFound ? 'Not found' : 'This could not be loaded')}</p>
      <p className={styles.stateBody}>{errorMessage(error)}</p>
      {onRetry && !notFound ? (
        <div className={styles.stateAction}>
          <Button onClick={onRetry}>Try again</Button>
        </div>
      ) : null}
    </div>
  );
}

/** Shown where a list or section has nothing in it. Says what to do next. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={styles.state}>
      <p className={styles.stateTitle}>{title}</p>
      {children ? <div className={styles.stateBody}>{children}</div> : null}
      {action ? <div className={styles.stateAction}>{action}</div> : null}
    </div>
  );
}

/** Renders a single record once it has loaded; handles the loading and error states. */
export function QueryView<T>({ query, children, loadingLabel }: { query: QueryState<T>; children: (data: T) => ReactNode; loadingLabel?: string }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.reload()} />;
  return <Loading label={loadingLabel} />;
}

/** Renders a list once it has loaded; handles loading, error, empty and "load more". */
export function ListView<T>({ list, children, empty }: { list: ListState<T>; children: (items: T[]) => ReactNode; empty: ReactNode }) {
  if (list.loading) return <Loading />;
  if (list.error && list.items.length === 0) return <ErrorState error={list.error} onRetry={() => void list.reload()} />;
  if (list.items.length === 0) return <>{empty}</>;
  return (
    <>
      {children(list.items)}
      {list.hasMore ? (
        <div className={styles.more}>
          <Button onClick={() => void list.loadMore()} busy={list.loadingMore} busyLabel="Loading…">
            Show more
          </Button>
        </div>
      ) : null}
    </>
  );
}
