'use client';

import type { Payment, Role } from '@pm/types';
import Link from 'next/link';
import { formatDate, formatInstantDate } from '@/lib/format';
import { PAYMENT_METHOD_LABEL, PAYMENT_MODE_LABEL, PAYMENT_STATUS, label, lookup } from '@/lib/labels';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { Money, RowList } from '@/components/ui/Facts';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';
import styles from './rent.module.css';

/** The roles that use the rent screens: staff for the whole organization, a tenant for their own. */
export const RENT_ROLES: Role[] = [...STAFF_ROLES, 'TENANT'];

/** The day a payment was made: the date given for an offline payment, otherwise when it was captured or started. */
export function paymentDay(payment: Payment): string {
  if (payment.paid_on) return formatDate(payment.paid_on);
  return formatInstantDate(payment.captured_at ?? payment.created_at);
}

/** "Online (UPI)", "Cash", "Bank transfer". */
export function paymentModeText(mode: string, method: string | null): string {
  const modeText = label(PAYMENT_MODE_LABEL, mode);
  return method ? `${modeText} (${label(PAYMENT_METHOD_LABEL, method)})` : modeText;
}

/** A receipt exists once the payment has been captured; the API then gives it a receipt number. */
export function hasReceipt(payment: Payment): boolean {
  return Boolean(payment.receipt_no);
}

/**
 * Payments as a phone-friendly list, for tenants: amount and date, the invoice it paid,
 * the status in words, and a receipt link once there is a receipt.
 */
export function TenantPaymentRows({ payments, listLabel }: { payments: Payment[]; listLabel: string }) {
  return (
    <RowList
      label={listLabel}
      items={payments.map((payment) => ({
        key: payment.id,
        title: (
          <Link href={routes.payment(payment.id)} className={styles.tapLink}>
            <Money value={payment.amount} currency={payment.currency} />
            <span className="visually-hidden">, payment {payment.payment_no}</span>
          </Link>
        ),
        detail: `${paymentDay(payment)} · Invoice ${payment.invoice_no} · ${paymentModeText(payment.mode, payment.method)}`,
        aside: (
          <>
            <StatusBadge info={lookup(PAYMENT_STATUS, payment.status)} />
            {hasReceipt(payment) ? (
              <Link href={routes.receipt(payment.id)} className={styles.tapLink}>
                Receipt<span className="visually-hidden"> for payment {payment.payment_no}</span>
              </Link>
            ) : null}
          </>
        ),
      }))}
    />
  );
}

/** Payments as a ledger table, for staff. `showParty` adds the tenant, unit and invoice columns. */
export function StaffPaymentsTable({ payments, caption, showParty }: { payments: Payment[]; caption: string; showParty: boolean }) {
  const columns: Column<Payment>[] = [
    {
      key: 'payment',
      header: 'Payment',
      cell: (payment) => (
        <>
          <Link href={routes.payment(payment.id)} className="strong nowrap">
            {payment.payment_no}
          </Link>
          {payment.is_duplicate ? <div className="small muted">Second payment for a settled invoice</div> : null}
        </>
      ),
      nowrap: !showParty,
    },
    { key: 'date', header: 'Date', cell: (payment) => paymentDay(payment), nowrap: true },
    ...(showParty
      ? ([
          {
            key: 'tenant',
            header: 'Tenant',
            cell: (payment) => (
              <>
                {payment.tenant_name}
                <div className="small muted">{payment.unit_label}</div>
              </>
            ),
            hideOnPhone: true,
          },
          {
            key: 'invoice',
            header: 'Invoice',
            cell: (payment) => <Link href={routes.invoice(payment.invoice_id)}>{payment.invoice_no}</Link>,
            hideOnPhone: true,
            nowrap: true,
          },
        ] satisfies Column<Payment>[])
      : []),
    {
      key: 'mode',
      header: 'Paid by',
      cell: (payment) => (
        <>
          {paymentModeText(payment.mode, payment.method)}
          {payment.reference ? <div className="small muted">Ref. {payment.reference}</div> : null}
        </>
      ),
      hideOnPhone: true,
    },
    { key: 'amount', header: 'Amount', align: 'right', cell: (payment) => <Money value={payment.amount} currency={payment.currency} /> },
    { key: 'status', header: 'Status', cell: (payment) => <StatusBadge info={lookup(PAYMENT_STATUS, payment.status)} /> },
    {
      key: 'receipt',
      header: 'Receipt',
      cell: (payment) => (hasReceipt(payment) ? <Link href={routes.receipt(payment.id)}>{payment.receipt_no}</Link> : <span className="muted">–</span>),
      hideOnPhone: true,
      nowrap: true,
    },
  ];
  return <DataTable caption={caption} columns={columns} rows={payments} rowKey={(payment) => payment.id} />;
}
