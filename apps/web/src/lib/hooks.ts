'use client';

import { useEffect, useState } from 'react';
import { currentTime } from './clock';

/** The value, once it has stopped changing for `delayMs`. For search boxes that query as you type. */
export function useDebounced<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** The current time, refreshed on an interval, for "time left" readings that should not go stale. */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => currentTime());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(currentTime()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
