import type { Me, One, Session } from '@pm/types';
import { DEMO, demoFetch } from './demo';

/**
 * The signed-in session, held in memory only.
 *
 * The access token is a module variable: it is never written to localStorage, sessionStorage or a
 * cookie, so a page reload starts without it and restores the session through the httpOnly refresh
 * cookie (POST /api/v1/auth/refresh), which JavaScript cannot read.
 */

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

export interface SessionSnapshot {
  status: SessionStatus;
  user: Me | null;
}

let accessToken: string | null = null;
let snapshot: SessionSnapshot = { status: 'loading', user: null };
const listeners = new Set<() => void>();

function publish(next: SessionSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSnapshot(): SessionSnapshot {
  return snapshot;
}

const SERVER_SNAPSHOT: SessionSnapshot = { status: 'loading', user: null };
export function getServerSnapshot(): SessionSnapshot {
  return SERVER_SNAPSHOT;
}

export function getAccessToken(): string | null {
  return accessToken;
}

/** Stores a session returned by login, register, refresh or switch-organization. */
export function setSession(session: Session, options: { broadcast?: boolean } = {}) {
  accessToken = session.access_token;
  publish({ status: 'authenticated', user: session.user });
  if (options.broadcast) announce('changed');
}

/** Replaces the cached profile, for example after the tenant's own details change. */
export function setUser(user: Me) {
  if (snapshot.status === 'authenticated') publish({ status: 'authenticated', user });
}

/** Forgets the session in this tab. Does not call the API. */
export function clearSession(options: { broadcast?: boolean } = {}) {
  accessToken = null;
  publish({ status: 'anonymous', user: null });
  if (options.broadcast) announce('signed-out');
}

// -------------------------------------------------------------------------------------------------
// Refresh
// -------------------------------------------------------------------------------------------------

/** `denied`: the cookie is missing or no longer valid. `unreachable`: the server did not answer. */
export type RefreshResult = 'ok' | 'denied' | 'unreachable';

let inFlight: Promise<RefreshResult> | null = null;

/**
 * Exchanges the refresh cookie for a new access token.
 *
 * Callers that arrive while a refresh is running share its promise, so one page never sends two.
 * Refresh tokens rotate and reusing an old one revokes the whole session family, so the request is
 * also serialized across tabs with the Web Locks API where the browser has it.
 */
export function refreshSession(): Promise<RefreshResult> {
  if (!inFlight) {
    inFlight = runRefresh().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function runRefresh(): Promise<RefreshResult> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks) {
    return (await locks.request('pm-auth-refresh', () => requestRefresh())) as RefreshResult;
  }
  return requestRefresh();
}

async function requestRefresh(): Promise<RefreshResult> {
  let response: Response;
  try {
    response = DEMO
      ? await demoFetch('POST', '/auth/refresh')
      : await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
  } catch {
    return 'unreachable';
  }
  if (response.status === 401 || response.status === 403) return 'denied';
  if (!response.ok) return 'unreachable';
  try {
    const body = (await response.json()) as One<Session>;
    if (!body?.data?.access_token || !body.data.user) return 'unreachable';
    setSession(body.data);
    return 'ok';
  } catch {
    return 'unreachable';
  }
}

// -------------------------------------------------------------------------------------------------
// Other tabs
// -------------------------------------------------------------------------------------------------

/**
 * Tabs share the refresh cookie but not the in-memory token. When one tab signs out or switches
 * organization the others are told, so no tab keeps working as a session that has ended. The
 * message carries no token and no personal data, only the kind of change.
 */
type TabMessage = 'signed-out' | 'changed';
let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) channel = new BroadcastChannel('pm-session');
  return channel;
}

function announce(message: TabMessage) {
  try {
    getChannel()?.postMessage(message);
  } catch {
    // Other tabs will catch up on their next request.
  }
}

/** Starts listening for session changes made in other tabs. Returns a cleanup function. */
export function listenToOtherTabs(): () => void {
  const bc = getChannel();
  if (!bc) return () => {};
  const onMessage = (event: MessageEvent<TabMessage>) => {
    if (event.data === 'signed-out') {
      clearSession();
    } else if (event.data === 'changed') {
      void refreshSession().then((result) => {
        if (result === 'denied') clearSession();
      });
    }
  };
  bc.addEventListener('message', onMessage);
  return () => bc.removeEventListener('message', onMessage);
}
