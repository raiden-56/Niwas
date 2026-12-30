import type { ReactNode } from 'react';
import styles from './Filters.module.css';

/** The row of filters above a list. Fields inside keep their visible labels. */
export function FilterBar({ children, label = 'Filters' }: { children: ReactNode; label?: string }) {
  return (
    <div role="search" aria-label={label} className={`${styles.bar} no-print`}>
      {children}
    </div>
  );
}
