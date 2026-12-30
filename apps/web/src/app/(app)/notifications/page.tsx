'use client';

import type { Notification } from '@pm/types';
import { useState } from 'react';
import { errorMessage } from '@/lib/api';
import { useList } from '@/lib/query';
import { NotificationItem, useNotifications } from '@/components/shell/Notifications';
import { Button } from '@/components/ui/Button';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { LiveMessage } from '@/components/ui/Status';
import styles from './notifications.module.css';

export default function NotificationsPage() {
  const list = useList<Notification>('/notifications');
  const { markRead, markAllRead, unreadCount } = useNotifications();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'danger' } | null>(null);

  const now = new Date().toISOString();
  const anyUnread = unreadCount > 0 || list.items.some((item) => !item.read_at);

  async function readOne(id: string) {
    try {
      await markRead(id);
      list.setItems((items) => items.map((item) => (item.id === id ? { ...item, read_at: item.read_at ?? now } : item)));
    } catch (caught) {
      setMessage({ text: errorMessage(caught), tone: 'danger' });
    }
  }

  async function readAll() {
    setBusy(true);
    setMessage(null);
    try {
      await markAllRead();
      list.setItems((items) => items.map((item) => ({ ...item, read_at: item.read_at ?? now })));
      setMessage({ text: 'All notifications are marked as read.', tone: 'ok' });
    } catch (caught) {
      setMessage({ text: errorMessage(caught), tone: 'danger' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageBody>
      <PageHeader
        title="Notifications"
        actions={
          anyUnread ? (
            <Button onClick={() => void readAll()} busy={busy}>
              Mark all as read
            </Button>
          ) : null
        }
      />
      <LiveMessage message={message?.text ?? null} tone={message?.tone} />
      <ListView
        list={list}
        empty={
          <EmptyState title="No notifications yet">
            <p>Rent reminders, maintenance updates and requests that need you will appear here.</p>
          </EmptyState>
        }
      >
        {(items) => (
          <ul className={styles.list}>
            {items.map((item) => (
              <li key={item.id} className={item.read_at ? styles.read : styles.unread}>
                <NotificationItem item={item} onOpen={(opened) => void readOne(opened.id)} />
                {item.read_at ? null : (
                  <div className={styles.rowAction}>
                    <Button variant="quiet" size="sm" onClick={() => void readOne(item.id)}>
                      Mark as read
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </ListView>
    </PageBody>
  );
}
