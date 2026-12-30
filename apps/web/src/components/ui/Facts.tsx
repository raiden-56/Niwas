import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatMoney } from '@/lib/format';
import styles from './Facts.module.css';

export interface Fact {
  label: string;
  value: ReactNode;
  /** Spans the full width, for long text. */
  wide?: boolean;
}

/** Label and value pairs (a description list). Empty values show a dash. */
export function Facts({ items, columns = 2 }: { items: (Fact | null | false | undefined)[]; columns?: 1 | 2 | 3 }) {
  const shown = items.filter((item): item is Fact => Boolean(item));
  return (
    <dl className={`${styles.facts} ${styles[`cols${columns}`]}`}>
      {shown.map((item) => (
        <div key={item.label} className={item.wide ? styles.wide : undefined}>
          <dt className={styles.term}>{item.label}</dt>
          <dd className={styles.value}>{item.value === null || item.value === undefined || item.value === '' ? '–' : item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** An amount of money: tabular numerals, never wrapped. */
export function Money({ value, currency = 'INR', className }: { value: number | null | undefined; currency?: string; className?: string }) {
  return <span className={['num', className ?? ''].filter(Boolean).join(' ')}>{formatMoney(value, currency)}</span>;
}

export interface StatProps {
  label: string;
  value: ReactNode;
  /** A line of context under the figure. */
  note?: ReactNode;
  /** Makes the whole tile a link. */
  href?: string;
  tone?: 'default' | 'warn' | 'danger';
}

/** One headline figure on a dashboard. */
export function Stat({ label, value, note, href, tone = 'default' }: StatProps) {
  const content = (
    <>
      <span className={styles.statLabel}>{label}</span>
      <span className={[styles.statValue, tone === 'danger' ? styles.statDanger : '', tone === 'warn' ? styles.statWarn : ''].filter(Boolean).join(' ')}>{value}</span>
      {note ? <span className={styles.statNote}>{note}</span> : null}
    </>
  );
  return href ? (
    <Link href={href} className={`${styles.stat} ${styles.statLink}`}>
      {content}
    </Link>
  ) : (
    <div className={styles.stat}>{content}</div>
  );
}

/** A row of headline figures: two across on a phone, more as the screen widens. */
export function StatGrid({ children }: { children: ReactNode }) {
  return <div className={styles.statGrid}>{children}</div>;
}

export interface TimelineEntry {
  key: string;
  title: ReactNode;
  /** Who and when. */
  meta?: ReactNode;
  body?: ReactNode;
}

/** Events in order, oldest first, joined by a rule down the left. */
export function Timeline({ entries }: { entries: TimelineEntry[] }) {
  return (
    <ol className={styles.timeline}>
      {entries.map((entry) => (
        <li key={entry.key} className={styles.event}>
          <p className={styles.eventTitle}>{entry.title}</p>
          {entry.meta ? <p className={styles.eventMeta}>{entry.meta}</p> : null}
          {entry.body ? <div className={styles.eventBody}>{entry.body}</div> : null}
        </li>
      ))}
    </ol>
  );
}

/**
 * A plain list of rows that each link somewhere: the phone-friendly alternative to a table.
 * Each row has a main line, an optional second line, and an optional right-hand figure or status.
 */
export interface RowItem {
  key: string;
  href?: string | null;
  title: ReactNode;
  detail?: ReactNode;
  aside?: ReactNode;
}

export function RowList({ items, label }: { items: RowItem[]; label: string }) {
  return (
    <ul className={styles.rows} aria-label={label}>
      {items.map((item) => {
        const inner = (
          <>
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{item.title}</span>
              {item.detail ? <span className={styles.rowDetail}>{item.detail}</span> : null}
            </span>
            {item.aside ? <span className={styles.rowAside}>{item.aside}</span> : null}
          </>
        );
        return (
          <li key={item.key}>
            {item.href ? (
              <Link href={item.href} className={`${styles.row} ${styles.rowLink}`}>
                {inner}
              </Link>
            ) : (
              <div className={styles.row}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
