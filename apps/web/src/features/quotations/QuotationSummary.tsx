import type { Quotation } from '@pm/types';
import { formatBasisPoints, formatDate, formatDateTime, formatMoney, plural } from '@/lib/format';
import { QUOTATION_ITEM_TYPE_LABEL, QUOTATION_STATUS_FOR_VENDOR, label, lookup } from '@/lib/labels';
import { quantityFromNumber, quantityToInput } from '@/lib/quote-math';
import { Facts } from '@/components/ui/Facts';
import { StatusBadge } from '@/components/ui/Status';
import { QuotationTotals } from './Totals';
import styles from './Quotation.module.css';

function quantityText(quantity: number, unit: string | null): string {
  const thousandths = quantityFromNumber(quantity);
  const text = thousandths === null ? String(quantity) : quantityToInput(thousandths);
  return unit ? `${text} ${unit}` : text;
}

/**
 * A quotation as the server holds it, for the vendor who wrote it: its lines, the server's own
 * totals, and its terms. Read only.
 */
export function QuotationSummary({ quotation }: { quotation: Quotation }) {
  return (
    <div className={styles.stack}>
      <Facts
        items={[
          { label: 'Quotation', value: `${quotation.quotation_no}${quotation.revision > 1 ? `, revision ${quotation.revision}` : ''}` },
          { label: 'Status', value: <StatusBadge info={lookup(QUOTATION_STATUS_FOR_VENDOR, quotation.status)} /> },
          quotation.submitted_at ? { label: 'Submitted', value: formatDateTime(quotation.submitted_at) } : null,
          { label: 'Valid until', value: formatDate(quotation.valid_until) },
          { label: 'Days to complete', value: plural(quotation.estimated_days, 'day') },
          { label: 'Warranty', value: quotation.warranty_days ? plural(quotation.warranty_days, 'day') : 'None offered' },
          quotation.notes ? { label: 'Notes', value: <span className="prose">{quotation.notes}</span>, wide: true } : null,
        ]}
      />

      <ul className={styles.items} aria-label="Quotation lines">
        {quotation.items.map((item) => (
          <li key={item.line_no} className={styles.item}>
            <span className={styles.itemMain}>
              <span className={styles.itemName}>{item.description}</span>
              <span className={styles.itemMeta}>
                {label(QUOTATION_ITEM_TYPE_LABEL, item.item_type)}
                {' · '}
                {quantityText(item.quantity, item.unit)} at {formatMoney(item.unit_price_amount, quotation.currency)}
                {item.tax_rate_bp > 0 ? ` · tax ${formatBasisPoints(item.tax_rate_bp)}` : ''}
              </span>
            </span>
            <span className={styles.itemAmount}>{formatMoney(item.line_total_amount, quotation.currency)}</span>
          </li>
        ))}
      </ul>

      <QuotationTotals
        title="Totals"
        currency={quotation.currency}
        figures={{
          material: quotation.material_amount,
          labour: quotation.labour_amount,
          other: quotation.other_amount,
          discount: quotation.discount_amount,
          tax: quotation.tax_amount,
          total: quotation.total_amount,
        }}
      />
    </div>
  );
}
