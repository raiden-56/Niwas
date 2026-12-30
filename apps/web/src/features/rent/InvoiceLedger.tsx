import type { Invoice } from '@pm/types';
import { INVOICE_LINE_LABEL, label } from '@/lib/labels';
import { Money } from '@/components/ui/Facts';
import { TableFrame } from '@/components/ui/Table';
import styles from './rent.module.css';

/**
 * The lines of an invoice followed by its totals, ruled off like a page of an account book.
 * Waivers and applied credit arrive as negative amounts and are shown that way.
 */
export function InvoiceLedger({ invoice }: { invoice: Invoice }) {
  const lines = invoice.lines ?? [];
  const currency = invoice.currency;
  return (
    <TableFrame label="Invoice lines and totals">
      <table className={styles.ledger}>
        <caption className="visually-hidden">Invoice lines and totals</caption>
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col" className={styles.amount}>
              Amount
            </th>
          </tr>
        </thead>
        <tbody className={styles.lines}>
          {lines.length === 0 ? (
            <tr>
              <td colSpan={2} className={styles.noLines}>
                This invoice has no lines.
              </td>
            </tr>
          ) : (
            lines.map((line) => {
              const kind = label(INVOICE_LINE_LABEL, line.line_type);
              return (
                <tr key={line.line_no}>
                  <td>
                    {line.description}
                    {kind.toLowerCase() === line.description.trim().toLowerCase() ? null : <div className="small muted">{kind}</div>}
                  </td>
                  <td className={styles.amount}>
                    <Money value={line.amount} currency={currency} />
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
        <tbody className={styles.totals}>
          <tr>
            <th scope="row">Subtotal</th>
            <td className={styles.amount}>
              <Money value={invoice.subtotal_amount} currency={currency} />
            </td>
          </tr>
          {invoice.late_fee_amount !== 0 ? (
            <tr>
              <th scope="row">Late fee</th>
              <td className={styles.amount}>
                <Money value={invoice.late_fee_amount} currency={currency} />
              </td>
            </tr>
          ) : null}
          {invoice.tax_amount !== 0 ? (
            <tr>
              <th scope="row">Tax</th>
              <td className={styles.amount}>
                <Money value={invoice.tax_amount} currency={currency} />
              </td>
            </tr>
          ) : null}
          <tr className={styles.total}>
            <th scope="row">Total</th>
            <td className={styles.amount}>
              <Money value={invoice.total_amount} currency={currency} />
            </td>
          </tr>
          <tr>
            <th scope="row">Paid</th>
            <td className={styles.amount}>
              <Money value={invoice.amount_paid} currency={currency} />
            </td>
          </tr>
          <tr className={styles.balance}>
            <th scope="row">Balance due</th>
            <td className={styles.amount}>
              <Money value={invoice.balance_amount} currency={currency} />
            </td>
          </tr>
        </tbody>
      </table>
    </TableFrame>
  );
}
