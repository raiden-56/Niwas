'use client';

import type { Receipt } from '@pm/types';
import { useParams } from 'next/navigation';
import { ApiError, seg } from '@/lib/api';
import { formatDateTime, formatMoney, formatPeriod } from '@/lib/format';
import { useRecord } from '@/lib/query';
import { routes } from '@/lib/routes';
import { RENT_ROLES, paymentModeText } from '@/features/rent/payments';
import { RoleGate } from '@/components/shell/AppShell';
import { Button, ButtonLink } from '@/components/ui/Button';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ErrorState, Loading } from '@/components/ui/States';
import styles from './receipt.module.css';

export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={RENT_ROLES}>
      <ReceiptLoader paymentId={id} />
    </RoleGate>
  );
}

function ReceiptLoader({ paymentId }: { paymentId: string }) {
  const query = useRecord<Receipt>(`/payments/${seg(paymentId)}/receipt`);

  if (query.data) return <ReceiptView receipt={query.data} paymentId={paymentId} />;

  if (query.error) {
    const notCaptured = query.error instanceof ApiError && query.error.code === 'PAYMENT_NOT_CAPTURED';
    return (
      <PageBody>
        <PageHeader title="Receipt" back={{ href: routes.payment(paymentId), label: 'Payment' }} />
        {notCaptured ? (
          <EmptyState title="There is no receipt for this payment yet" action={<ButtonLink href={routes.payment(paymentId)}>Back to the payment</ButtonLink>}>
            <p>A receipt is issued once the money has been received. This payment has not been received, so there is nothing to show.</p>
          </EmptyState>
        ) : (
          <ErrorState error={query.error} onRetry={() => void query.reload()} />
        )}
      </PageBody>
    );
  }

  return <Loading label="Loading the receipt…" />;
}

function ReceiptView({ receipt, paymentId }: { receipt: Receipt; paymentId: string }) {
  const amount = formatMoney(receipt.amount, receipt.currency);
  return (
    <PageBody>
      {/* The heading and buttons are for the screen. On paper, only the receipt itself is printed. */}
      <div className="no-print">
        <PageHeader
          title={`Receipt ${receipt.receipt_no}`}
          back={{ href: routes.payment(paymentId), label: `Payment ${receipt.payment_no}` }}
          actions={
            <Button variant="primary" onClick={() => window.print()}>
              Print
            </Button>
          }
        />
      </div>

      <article className={styles.sheet} aria-label={`Receipt ${receipt.receipt_no}`}>
        <header className={styles.head}>
          <div>
            <p className={styles.organization}>{receipt.organization_name}</p>
            <p className={styles.kind}>Rent receipt</p>
          </div>
          <dl className={styles.numbers}>
            <div>
              <dt>Receipt no.</dt>
              <dd className="num">{receipt.receipt_no}</dd>
            </div>
            <div>
              <dt>Received at</dt>
              <dd className="num">{formatDateTime(receipt.captured_at)}</dd>
            </div>
          </dl>
        </header>

        <div className={styles.amountRow}>
          <span className={styles.amountLabel}>Amount received</span>
          <span className={`${styles.amount} num`}>{amount}</span>
        </div>

        <dl className={styles.facts}>
          <div>
            <dt>Received from</dt>
            <dd>{receipt.tenant_name}</dd>
          </div>
          <div>
            <dt>For</dt>
            <dd>
              {receipt.unit_label}
            </dd>
          </div>
          <div>
            <dt>Period</dt>
            <dd>{formatPeriod(receipt.period_start, receipt.period_end)}</dd>
          </div>
          <div>
            <dt>Paid by</dt>
            <dd>{paymentModeText(receipt.mode, receipt.method)}</dd>
          </div>
          <div>
            <dt>Reference</dt>
            <dd className={styles.wrap}>{receipt.reference || '–'}</dd>
          </div>
          <div>
            <dt>Payment no.</dt>
            <dd className="num">{receipt.payment_no}</dd>
          </div>
          <div>
            <dt>Invoice no.</dt>
            <dd className="num">{receipt.invoice_no}</dd>
          </div>
        </dl>

        <table className={styles.totals}>
          <caption className="visually-hidden">Invoice position after this payment</caption>
          <tbody>
            <tr>
              <th scope="row">Invoice total</th>
              <td className="num">{formatMoney(receipt.invoice_total_amount, receipt.currency)}</td>
            </tr>
            <tr>
              <th scope="row">This payment</th>
              <td className="num">{amount}</td>
            </tr>
            <tr className={styles.balance}>
              <th scope="row">Balance on the invoice after this payment</th>
              <td className="num">{formatMoney(receipt.invoice_balance_amount, receipt.currency)}</td>
            </tr>
          </tbody>
        </table>

        <p className={styles.foot}>This receipt was generated by the system from the payment record and is valid without a signature.</p>
      </article>
    </PageBody>
  );
}
