import type { ReactNode } from 'react';
import type { StatusInfo, Tone } from '@/lib/labels';
import styles from './Status.module.css';

/** Labels longer than this may wrap; shorter ones stay on one line. */
const LONG_LABEL = 24;

/** A short status in plain words. The colour only supports the text; it never stands alone. */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  const long = typeof children === 'string' && children.length > LONG_LABEL;
  return <span className={[styles.badge, styles[tone], long ? styles.long : ''].filter(Boolean).join(' ')}>{children}</span>;
}

/** A status from one of the maps in `lib/labels`: `<StatusBadge info={lookup(INVOICE_STATUS, invoice.status)} />`. */
export function StatusBadge({ info }: { info: StatusInfo }) {
  return <Badge tone={info.tone}>{info.label}</Badge>;
}

/** A boxed message. Use `role="status"` for results of an action and `role="alert"` for problems. */
export function Notice({
  tone = 'info',
  title,
  children,
  role,
  className,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  role?: 'status' | 'alert' | 'note';
  className?: string;
}) {
  return (
    <div className={[styles.notice, styles[tone], className ?? ''].filter(Boolean).join(' ')} role={role}>
      {title ? <p className={styles.noticeTitle}>{title}</p> : null}
      {children ? <div className={styles.noticeBody}>{children}</div> : null}
    </div>
  );
}

/**
 * A polite live region for the outcome of an action that keeps the person on the same screen.
 * It stays in the page while empty so that screen readers announce the text when it appears.
 */
export function LiveMessage({ message, tone = 'ok' }: { message: string | null; tone?: Tone }) {
  return (
    <div role="status" aria-live="polite">
      {message ? <Notice tone={tone}>{message}</Notice> : null}
    </div>
  );
}
