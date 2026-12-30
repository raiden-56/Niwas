import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './Page.module.css';

/** The product's name. "Niwas" is Hindi for a home or residence. */
export const APP_NAME = 'Niwas';

export interface PageHeaderProps {
  title: string;
  /** A link back to the list this screen belongs to. */
  back?: { href: string; label: string };
  /** Small text above the title, such as a reference number. */
  eyebrow?: ReactNode;
  /** Shown next to the title, usually a status. */
  meta?: ReactNode;
  /** Buttons on the right (below the title on a phone). */
  actions?: ReactNode;
  /** One or two lines under the title. */
  children?: ReactNode;
}

/** The heading of a screen. Also sets the browser tab's title. */
export function PageHeader({ title, back, eyebrow, meta, actions, children }: PageHeaderProps) {
  return (
    <header className={styles.header}>
      <title>{`${title} · ${APP_NAME}`}</title>
      {back ? (
        <Link href={back.href} className={`${styles.back} no-print`}>
          <span aria-hidden="true">‹ </span>
          {back.label}
        </Link>
      ) : null}
      <div className={styles.headerRow}>
        <div className={styles.headerText}>
          {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{title}</h1>
            {meta}
          </div>
          {children ? <div className={styles.lede}>{children}</div> : null}
        </div>
        {actions ? <div className={`${styles.headerActions} no-print`}>{actions}</div> : null}
      </div>
    </header>
  );
}

export interface SectionProps {
  title: ReactNode;
  /** Buttons or links on the heading's right. */
  actions?: ReactNode;
  /** A line of explanation under the heading. */
  description?: ReactNode;
  children: ReactNode;
  id?: string;
  className?: string;
}

/** A titled part of a screen: a heading over a hairline rule, then the content. */
export function Section({ title, actions, description, children, id, className }: SectionProps) {
  return (
    <section id={id} className={[styles.section, className ?? ''].filter(Boolean).join(' ')}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>{title}</h2>
        {actions ? <div className={`${styles.sectionActions} no-print`}>{actions}</div> : null}
      </div>
      {description ? <p className={styles.sectionDescription}>{description}</p> : null}
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

/** A bordered box on the lighter surface colour, for forms and grouped facts. */
export function Card({ children, className, title, padded = true }: { children: ReactNode; className?: string; title?: ReactNode; padded?: boolean }) {
  return (
    <div className={[styles.card, padded ? styles.cardPadded : '', className ?? ''].filter(Boolean).join(' ')}>
      {title ? <h3 className={styles.cardTitle}>{title}</h3> : null}
      {children}
    </div>
  );
}

/** The vertical flow of a screen: consistent space between the header and each section. */
export function PageBody({ children }: { children: ReactNode }) {
  return <div className={styles.body}>{children}</div>;
}
