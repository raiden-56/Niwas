import type { ReactNode } from 'react';
import { formatMoney } from '@/lib/format';
import styles from './Quotation.module.css';

export interface TotalsFigures {
  material: number;
  labour: number;
  other: number;
  discount: number;
  tax: number;
  total: number;
}

/** The breakdown of a quotation, ending in the total between a single and a double rule. */
export function QuotationTotals({ title, figures, currency, children }: { title: string; figures: TotalsFigures; currency: string; children?: ReactNode }) {
  const subtotal = figures.material + figures.labour + figures.other;
  return (
    <div className={styles.totals}>
      <h3 className={styles.totalsTitle}>{title}</h3>
      <dl className={styles.totalsList}>
        <Row label="Material" value={formatMoney(figures.material, currency)} />
        <Row label="Labour" value={formatMoney(figures.labour, currency)} />
        <Row label="Other" value={formatMoney(figures.other, currency)} />
        <Row label="Amount before tax" value={formatMoney(subtotal, currency)} />
        <Row label="Discount" value={figures.discount > 0 ? formatMoney(-figures.discount, currency) : formatMoney(0, currency)} />
        <Row label="Tax" value={formatMoney(figures.tax, currency)} />
        <div className={`${styles.totalsRow} ${styles.totalsGrand}`}>
          <dt>Total</dt>
          <dd>{formatMoney(figures.total, currency)}</dd>
        </div>
      </dl>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.totalsRow}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
