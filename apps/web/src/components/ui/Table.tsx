import type { ReactNode } from 'react';
import styles from './Table.module.css';

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** Money and counts are right-aligned with tabular numerals. */
  align?: 'left' | 'right';
  /** Dropped below 640px so the important columns fit a phone. */
  hideOnPhone?: boolean;
  /** Keeps the cell on one line. */
  nowrap?: boolean;
}

export interface DataTableProps<T> {
  /** Names the table for screen readers; not shown. */
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** A final row, usually totals. One cell per column. */
  footer?: ReactNode[];
  dense?: boolean;
}

/**
 * A ledger-style table: hairline row rules, right-aligned figures. Wider than the screen, it
 * scrolls sideways inside its own frame (reachable by keyboard) instead of breaking the page.
 */
export function DataTable<T>({ caption, columns, rows, rowKey, footer, dense }: DataTableProps<T>) {
  return (
    <div className={styles.frame} role="region" aria-label={caption} tabIndex={0}>
      <table className={[styles.table, dense ? styles.dense : ''].filter(Boolean).join(' ')}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} scope="col" className={cellClass(column)}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td key={column.key} className={cellClass(column)}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {footer ? (
          <tfoot>
            <tr>
              {columns.map((column, index) => (
                <td key={column.key} className={cellClass(column)}>
                  {footer[index] ?? null}
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

function cellClass<T>(column: Column<T>): string | undefined {
  const names = [column.align === 'right' ? styles.right : '', column.hideOnPhone ? styles.hideOnPhone : '', column.nowrap ? styles.nowrap : '']
    .filter(Boolean)
    .join(' ');
  return names || undefined;
}

/** The same frame and table styling for tables laid out by hand (comparisons, totals). */
export function TableFrame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.frame} role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

export const tableStyles = styles;
