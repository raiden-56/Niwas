'use client';

import type { Me, Session } from '@pm/types';
import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { api } from './api';
import {
  clearSession,
  getServerSnapshot,
  getSnapshot,
  listenToOtherTabs,
  refreshSession,
  setSession,
  subscribe,
  type SessionStatus,
} from './session';

interface AuthValue {
  status: SessionStatus;
  user: Me | null;
  /** Stores the session returned by login or register. */
  signIn: (session: Session) => void;
  /** Ends the session on the server (clears the refresh cookie) and in this tab. */
  signOut: () => Promise<void>;
  /** Signs in to another of the user's organizations. */
  switchOrganization: (organizationId: string) => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  // First load: the access token is gone (it only ever lived in memory), so ask for a new one
  // with the refresh cookie. No cookie, or the server unreachable, means signed out.
  useEffect(() => {
    if (getSnapshot().status === 'loading') {
      void refreshSession().then((result) => {
        if (result !== 'ok' && getSnapshot().status === 'loading') clearSession();
      });
    }
    return listenToOtherTabs();
  }, []);

  const signIn = useCallback((session: Session) => {
    keepReturnPath = true;
    setSession(session, { broadcast: true });
  }, []);

  const signOut = useCallback(async () => {
    // Signing out on purpose: the next person to sign in should start at their own home page.
    keepReturnPath = false;
    returnPath = null;
    try {
      await api.post('/auth/logout');
    } catch {
      // The session is forgotten here either way; the cookie expires on its own.
    }
    clearSession({ broadcast: true });
  }, []);

  const switchOrganization = useCallback(async (organizationId: string) => {
    const session = await api.post<Session>('/auth/switch-organization', { organization_id: organizationId });
    setSession(session, { broadcast: true });
  }, []);

  const value = useMemo<AuthValue>(
    () => ({ status: snapshot.status, user: snapshot.user, signIn, signOut, switchOrganization }),
    [snapshot, signIn, signOut, switchOrganization],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

/** The signed-in user. Only for screens inside the app shell, which renders nothing until there is one. */
export function useMe(): Me {
  const { user } = useAuth();
  if (!user) throw new Error('useMe was called outside the signed-in area');
  return user;
}

// -------------------------------------------------------------------------------------------------
// Hand-offs kept in memory between the sign-in screens. Nothing here is written to storage or a URL.
// -------------------------------------------------------------------------------------------------

/** Where to go after signing in, when a signed-out visitor asked for a specific page. */
let returnPath: string | null = null;
let keepReturnPath = true;

export function rememberReturnPath(path: string | null) {
  if (keepReturnPath) returnPath = path;
}

export function takeReturnPath(): string | null {
  const path = returnPath;
  returnPath = null;
  return path;
}

/** A verified code for a phone number with no account yet, passed from sign-in to registration. */
export interface RegistrationHandoff {
  phone: string;
  challengeId: string;
  otp: string;
}

let registrationHandoff: RegistrationHandoff | null = null;

export function setRegistrationHandoff(handoff: RegistrationHandoff | null) {
  registrationHandoff = handoff;
}

/** Reads the hand-off without clearing it; the registration screen clears it when it is used up. */
export function getRegistrationHandoff(): RegistrationHandoff | null {
  return registrationHandoff;
}
