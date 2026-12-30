'use client';

import type { Notification, NotificationList } from '@pm/types';
import Link from 'next/link';
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { api, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { timeAgo } from '@/lib/format';
import { usePopover } from '@/lib/popover';
import { useQuery } from '@/lib/query';
import { entityHref, routes } from '@/lib/routes';
import styles from './Notifications.module.css';

interface NotificationsValue {
  unread: Notification[];
  unreadCount: number;
  /** Fetches the unread list again, for example after reading one on another screen. */
  reload: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
}

const NotificationsContext = createContext<NotificationsValue | null>(null);

const POLL_MS = 30_000;

/** Polls unread notifications every 30 seconds while the tab is visible and shares them with the shell. */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const query = useQuery<NotificationList>('notifications:unread', (signal) => api.getEnvelope<NotificationList>('/notifications', { query: { unread: true }, signal }), {
    refreshMs: POLL_MS,
  });
  const { reload, setData } = query;

  const markRead = useCallback(
    async (id: string) => {
      await api.post(`/notifications/${seg(id)}/read`);
      setData((previous) => {
        if (!previous) return previous;
        const data = previous.data.filter((item) => item.id !== id);
        const removed = previous.data.length - data.length;
        return { ...previous, data, unread_count: Math.max(0, previous.unread_count - removed) };
      });
    },
    [setData],
  );

  const markAllRead = useCallback(async () => {
    await api.post('/notifications/read-all');
    setData((previous) => (previous ? { ...previous, data: [], unread_count: 0 } : previous));
  }, [setData]);

  const value = useMemo<NotificationsValue>(
    () => ({
      unread: query.data?.data ?? [],
      unreadCount: query.data?.unread_count ?? query.data?.data.length ?? 0,
      reload,
      markRead,
      markAllRead,
    }),
    [query.data, reload, markRead, markAllRead],
  );

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export function useNotifications(): NotificationsValue {
  const value = useContext(NotificationsContext);
  if (!value) throw new Error('useNotifications must be used inside the app shell');
  return value;
}

/** One notification as a list entry. Links to its record when the type is one this role can open. */
export function NotificationItem({ item, onOpen }: { item: Notification; onOpen?: (item: Notification) => void }) {
  const me = useMe();
  const href = entityHref(item.entity_type, item.entity_id, me.role);
  const body = (
    <>
      <span className={styles.itemTitle}>
        {item.priority === 'HIGH' ? <span className={styles.high}>Important: </span> : null}
        {item.title}
      </span>
      <span className={styles.itemBody}>{item.body}</span>
      <span className={styles.itemTime}>
        {timeAgo(item.created_at)}
        {item.read_at ? null : ' · Unread'}
      </span>
    </>
  );
  return href ? (
    <Link href={href} className={`${styles.item} ${styles.itemLink}`} onClick={() => onOpen?.(item)}>
      {body}
    </Link>
  ) : (
    <div className={styles.item}>{body}</div>
  );
}

/** The bell in the top bar: unread count, and the unread notifications in a panel. */
export function NotificationBell() {
  const { unread, unreadCount, markRead, markAllRead } = useNotifications();
  const { open, toggle, close, triggerRef, panelRef } = usePopover();
  const shownCount = unreadCount > 99 ? '99+' : String(unreadCount);

  return (
    <div className={styles.wrap}>
      <button ref={triggerRef} type="button" className={styles.bell} aria-expanded={open} aria-haspopup="true" onClick={toggle}>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 8a5 5 0 0 1 10 0c0 4 1.5 5 1.5 5h-13S5 12 5 8Z" />
          <path d="M8.5 16a1.6 1.6 0 0 0 3 0" />
        </svg>
        <span className="visually-hidden">Notifications</span>
        {unreadCount > 0 ? (
          <span className={styles.count}>
            {shownCount}
            <span className="visually-hidden"> unread</span>
          </span>
        ) : null}
      </button>
      {open ? (
        <div ref={panelRef} className={styles.panel} role="region" aria-label="Unread notifications">
          <div className={styles.panelHead}>
            <h2 className={styles.panelTitle}>Notifications</h2>
            {unread.length > 0 ? (
              <button type="button" className={styles.textButton} onClick={() => void markAllRead().catch(() => {})}>
                Mark all as read
              </button>
            ) : null}
          </div>
          {unread.length === 0 ? (
            <p className={styles.none}>Nothing new. You are up to date.</p>
          ) : (
            <ul className={styles.list}>
              {unread.slice(0, 8).map((item) => (
                <li key={item.id}>
                  <NotificationItem
                    item={item}
                    onOpen={(opened) => {
                      close();
                      void markRead(opened.id).catch(() => {});
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className={styles.panelFoot}>
            <Link href={routes.notifications} onClick={close}>
              See all notifications
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}
