import { ArrowUpRight } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './dashboard.module.css';

type Tone = 'default' | 'warn' | 'danger';

function toneClass(tone: Tone | undefined): string {
  return tone === 'danger' ? styles.toneDanger! : tone === 'warn' ? styles.toneWarn! : '';
}

/** The top of a dashboard: the night panel, and the short list beside it on a wide screen. */
export function DashboardTop({ children }: { children: ReactNode }) {
  return <div className={styles.top}>{children}</div>;
}

/**
 * The one dark panel on a dashboard. It holds the figure the person opened the page for.
 * `on-dark` remaps the colour tokens, so everything inside uses the ordinary components.
 */
export function Hero({ label, link, children }: { label: string; link?: { href: string; text: string }; children: ReactNode }) {
  return (
    <section className={`${styles.hero} on-dark`} aria-label={label}>
      <div className={styles.heroHead}>
        <p className={styles.heroLabel}>{label}</p>
        {link ? (
          <Link href={link.href} className={styles.heroLink}>
            {link.text}
            <ArrowUpRight size={16} strokeWidth={1.5} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** The headline figure of the panel, with the line that says what it compares to. */
export function HeroFigure({ value, note }: { value: string; note?: ReactNode }) {
  return (
    <>
      <p className={styles.heroFigure}>{value}</p>
      {note ? <p className={styles.heroNote}>{note}</p> : null}
    </>
  );
}

/** A single goal as one bar. `share` is 0 to 1; the text alternative says the same thing in words. */
export function Meter({ share, label }: { share: number; label: string }) {
  const percent = Math.max(0, Math.min(100, share * 100));
  return (
    <div className={styles.meter} role="img" aria-label={label}>
      <span className={styles.meterFill} style={{ width: `${percent}%` }} />
    </div>
  );
}

export interface HeroFactItem {
  key: string;
  label: string;
  value: string;
  note?: string;
  href: string;
  tone?: Tone;
}

/** The supporting figures along the bottom of the panel. Each opens the list it counts. */
export function HeroFacts({ items }: { items: HeroFactItem[] }) {
  return (
    <ul className={styles.heroFacts}>
      {items.map((item) => (
        <li key={item.key}>
          <Link href={item.href} className={styles.heroFact}>
            <span className={styles.heroFactLabel}>{item.label}</span>
            <span className={`${styles.heroFactValue} ${toneClass(item.tone)}`}>{item.value}</span>
            {item.note ? <span className={styles.heroFactNote}>{item.note}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export interface QueueItem {
  key: string;
  label: string;
  value: string;
  note?: string;
  href: string;
  tone?: Tone;
}

/** Counts side by side inside the panel, for a queue of work. */
export function Queue({ items }: { items: QueueItem[] }) {
  return (
    <ul className={styles.queue}>
      {items.map((item) => (
        <li key={item.key}>
          <Link href={item.href} className={styles.queueItem}>
            <span className={`${styles.queueFigure} ${toneClass(item.tone)}`}>{item.value}</span>
            <span className={styles.queueLabel}>{item.label}</span>
            {item.note ? <span className={styles.queueNote}>{item.note}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export interface GlanceItem {
  key: string;
  label: string;
  value: string;
  note?: string;
  href?: string;
  tone?: Tone;
}

/** The short list beside the panel: a label, what it compares to, and the figure on the right. */
export function Glance({ label, items }: { label: string; items: GlanceItem[] }) {
  return (
    <ul className={styles.glance} aria-label={label}>
      {items.map((item) => {
        const content = (
          <>
            <span className={styles.glanceText}>
              <span className={styles.glanceLabel}>{item.label}</span>
              {item.note ? <span className={styles.glanceNote}>{item.note}</span> : null}
            </span>
            <span className={`${styles.glanceValue} ${toneClass(item.tone)}`}>{item.value}</span>
          </>
        );
        return (
          <li key={item.key}>
            {item.href ? (
              <Link href={item.href} className={styles.glanceRow}>
                {content}
              </Link>
            ) : (
              <div className={styles.glanceRow}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
