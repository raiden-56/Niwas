'use client';

import { useEffect, useMemo, useRef } from 'react';

export interface IdempotencyKey {
  /**
   * The key to send with this request body. A retry of the same body reuses the key, so a double
   * click or a lost response cannot create a second record. If the person changes the form, the
   * request is a different one and gets a new key.
   */
  keyFor(body: unknown): string;
  /** Call after success, so the next submission from the same form is a new request. */
  reset(): void;
}

/** A random UUID. `crypto.randomUUID` needs a secure context, so plain-http LAN testing falls back. */
export function randomUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * One idempotency key per opened form: created when the form mounts, not on each click, so a
 * second click or a retry after a lost response sends the same key.
 */
export function useIdempotencyKey(): IdempotencyKey {
  const state = useRef<{ key: string | null; fingerprint: string | null }>({ key: null, fingerprint: null });

  useEffect(() => {
    if (state.current.key === null) state.current.key = randomUuid();
  }, []);

  return useMemo<IdempotencyKey>(
    () => ({
      keyFor(body: unknown) {
        const fingerprint = JSON.stringify(body ?? null);
        const current = state.current;
        if (current.key === null || (current.fingerprint !== null && current.fingerprint !== fingerprint)) {
          current.key = randomUuid();
        }
        current.fingerprint = fingerprint;
        return current.key;
      },
      reset() {
        state.current = { key: randomUuid(), fingerprint: null };
      },
    }),
    [],
  );
}
