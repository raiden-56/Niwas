'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isAbort, type ListResult, type Query } from './api';

/**
 * A small data-fetching helper: load on mount and whenever the key changes, keep the previous
 * data on screen while reloading, cancel the request when the screen goes away.
 */

export interface QueryState<T> {
  data: T | undefined;
  error: unknown;
  /** True until the first answer (data or error) for the current key. */
  loading: boolean;
  /** True while any request is running, including background reloads. */
  fetching: boolean;
  /** Runs the request again and resolves when it settles. */
  reload: () => Promise<void>;
  /** Replaces the data, for example with the record a write just returned. */
  setData: (next: T | ((previous: T | undefined) => T | undefined)) => void;
}

export interface QueryOptions {
  /** When false the request is not sent (for example, an id is not known yet). */
  enabled?: boolean;
  /** Reload on this interval while the tab is visible. */
  refreshMs?: number;
}

export function useQuery<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>, options: QueryOptions = {}): QueryState<T> {
  const enabled = options.enabled ?? true;
  const refreshMs = options.refreshMs;

  const [state, setState] = useState<{ key: string; data: T | undefined; error: unknown; settled: boolean }>({
    key,
    data: undefined,
    error: null,
    settled: false,
  });
  const [fetching, setFetching] = useState(false);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const controllerRef = useRef<AbortController | null>(null);
  const runRef = useRef(0);

  const run = useCallback(async (): Promise<void> => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const runId = ++runRef.current;
    setFetching(true);
    try {
      const data = await fetcherRef.current(controller.signal);
      if (runId !== runRef.current) return;
      setState({ key, data, error: null, settled: true });
    } catch (error) {
      if (isAbort(error) || runId !== runRef.current) return;
      setState((previous) => ({ key, data: previous.key === key ? previous.data : undefined, error, settled: true }));
    } finally {
      if (runId === runRef.current) setFetching(false);
    }
  }, [key]);

  useEffect(() => {
    if (!enabled) return;
    void run();
    return () => {
      controllerRef.current?.abort();
      runRef.current++;
    };
  }, [enabled, run]);

  useEffect(() => {
    if (!enabled || !refreshMs) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void run();
    };
    const timer = window.setInterval(tick, refreshMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [enabled, refreshMs, run]);

  const setData = useCallback(
    (next: T | ((previous: T | undefined) => T | undefined)) => {
      setState((previous) => ({
        key,
        data: typeof next === 'function' ? (next as (p: T | undefined) => T | undefined)(previous.data) : next,
        error: null,
        settled: true,
      }));
    },
    [key],
  );

  // An answer for a previous key (another record, other filters) is never shown for this one.
  // A reload of the same key keeps the current data on screen until the new answer arrives.
  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : null,
    loading: enabled && !(current && state.settled),
    fetching,
    reload: run,
    setData,
  };
}

/** GET one record by path. */
export function useRecord<T>(path: string | null, options: QueryOptions & { query?: Query } = {}): QueryState<T> {
  const key = path ? `${path}?${JSON.stringify(options.query ?? {})}` : 'disabled';
  return useQuery<T>(key, (signal) => api.get<T>(path!, { query: options.query, signal }), {
    ...options,
    enabled: (options.enabled ?? true) && path !== null,
  });
}

export interface ListState<T> {
  items: T[];
  error: unknown;
  loading: boolean;
  fetching: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
  reload: () => Promise<void>;
  setItems: (next: T[] | ((previous: T[]) => T[])) => void;
}

/**
 * GET a list by path and filters. Follows `next_cursor` on demand: when the API reports another
 * page, `hasMore` is true and `loadMore` appends it (sent as `?cursor=`).
 */
export function useList<T>(path: string | null, query: Query = {}, options: QueryOptions = {}): ListState<T> {
  const key = path ? `${path}?${JSON.stringify(query)}` : 'disabled';
  const result = useQuery<ListResult<T>>(key, (signal) => api.list<T>(path!, { query, signal }), {
    ...options,
    enabled: (options.enabled ?? true) && path !== null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const { data, setData } = result;

  const loadMore = useCallback(async () => {
    if (!path || !data?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await api.list<T>(path, { query: { ...query, cursor: data.nextCursor } });
      setData((previous) => ({ items: [...(previous?.items ?? []), ...next.items], nextCursor: next.nextCursor }));
    } finally {
      setLoadingMore(false);
    }
    // `key` stands for path and query.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, data?.nextCursor, loadingMore, setData]);

  const setItems = useCallback(
    (next: T[] | ((previous: T[]) => T[])) => {
      setData((previous) => ({
        items: typeof next === 'function' ? next(previous?.items ?? []) : next,
        nextCursor: previous?.nextCursor ?? null,
      }));
    },
    [setData],
  );

  return {
    items: data?.items ?? EMPTY,
    error: result.error,
    loading: result.loading,
    fetching: result.fetching,
    hasMore: Boolean(data?.nextCursor),
    loadingMore,
    loadMore,
    reload: result.reload,
    setItems,
  };
}

const EMPTY: never[] = [];
