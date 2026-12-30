'use client';

import type { Invoice } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate, formatDateTime, formatPeriod } from '@/lib/format';
import { INVOICE_STATUS, INVOICE_TYPE_LABEL, label, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { InvoiceActions } from '@/features/rent/InvoiceActions';
import { InvoiceLedger } from '@/features/rent/InvoiceLedger';
import { PayPanel, isPayable } from '@/features/rent/PayPanel';
import { RENT_ROLES, StaffPaymentsTable, TenantPaymentRows } from '@/features/rent/payments';
import { RoleGate } from '@/components/shell/AppShell';
import { Facts } from '@/components/ui/Facts';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { LiveMessage, Notice, StatusBadge } from '@/components/ui/Status';

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={RENT_ROLES}>
      <InvoiceDetail id={id} />
    </RoleGate>
  );
}

function InvoiceDetail({ id }: { id: string }) {
  const query = useRecord<Invoice>(`/invoices/${seg(id)}`);
  return <QueryView query={query}>{(invoice) => <InvoiceView invoice={invoice} reload={query.reload} />}</QueryView>;
}

function InvoiceView({ invoice, reload }: { invoice: Invoice; reload: () => Promise<void> }) {
  const me = useMe();
  const staff = isStaff(me.role);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);
  const payments = invoice.payments ?? [];

  /** Fetches the invoice again after something changed it, then says what happened. */
  async function refresh(text: string, tone: 'ok' | 'warn' = 'ok') {
    await reload();
    setMessage({ text, tone });
  }

  const facts = (
    <Facts
      columns={staff ? 3 : 2}
      items={[
        staff ? { label: 'Tenant', value: <Link href={routes.tenant(invoice.tenant_id)}>{invoice.tenant_name}</Link> } : null,
        {
          label: staff ? 'Unit and property' : 'Home',
          value: staff ? (
            <>
              <Link href={routes.property(invoice.property_id)}>{invoice.unit_label}</Link>
            </>
          ) : (
            invoice.unit_label
          ),
        },
        { label: 'Lease', value: <Link href={routes.lease(invoice.lease_id)}>{invoice.lease_reference_no}</Link> },
        { label: 'Period', value: formatPeriod(invoice.period_start, invoice.period_end) },
        { label: 'Issued on', value: formatDate(invoice.issue_date) },
        { label: 'Due on', value: formatDate(invoice.due_date) },
        invoice.paid_at ? { label: 'Paid in full on', value: formatDateTime(invoice.paid_at) } : null,
        invoice.void_reason ? { label: 'Reason for voiding', value: <span className="prose">{invoice.void_reason}</span>, wide: true } : null,
      ]}
    />
  );

  const paymentsSection = (
    <Section title="Payments" description={staff ? undefined : 'Payments made against this invoice. A receipt is available once a payment has been received.'}>
      {payments.length === 0 ? (
        <p className="muted">{invoice.status === 'VOID' ? 'No payments were made against this invoice.' : 'No payments have been made against this invoice yet.'}</p>
      ) : staff ? (
        <StaffPaymentsTable payments={payments} caption="Payments against this invoice" showParty={false} />
      ) : (
        <TenantPaymentRows payments={payments} listLabel="Payments against this invoice" />
      )}
    </Section>
  );

  const ledgerSection = (
    <Section title="What this invoice covers">
      <InvoiceLedger invoice={invoice} />
    </Section>
  );

  return (
    <PageBody>
      <div className="print-letterhead">
        <div>
          <p className="print-letterhead-name">{me.organization.name}</p>
          <p className="small">Rent invoice</p>
        </div>
        <div className="print-letterhead-to">
          <p className="small">Billed to</p>
          <p className="strong">{invoice.tenant_name}</p>
          <p className="small">{invoice.unit_label}</p>
        </div>
      </div>
      <PageHeader
        title={`Invoice ${invoice.invoice_no}`}
        eyebrow={label(INVOICE_TYPE_LABEL, invoice.type)}
        back={{ href: routes.invoices, label: staff ? 'Rent invoices' : 'Rent' }}
        meta={<StatusBadge info={lookup(INVOICE_STATUS, invoice.status)} />}
      />
      <LiveMessage message={message?.text ?? null} tone={message?.tone} />

      {staff ? (
        <div className="split">
          <div className="split-side">
            <InvoiceActions invoice={invoice} onDone={refresh} />
          </div>
          <div className="stack-6">
            <Section title="Details">{facts}</Section>
            {ledgerSection}
            {paymentsSection}
          </div>
        </div>
      ) : (
        <div className="split">
          <div className="split-side">
          {isPayable(invoice) ? (
            <PayPanel key={`${invoice.id}:${invoice.balance_amount}`} invoice={invoice} onStale={(text, tone) => void refresh(text, tone)} onRestored={() => void reload()} />
          ) : invoice.status === 'PAID' ? (
            <Notice tone="ok" role="note" title="Paid in full">
              {invoice.paid_at ? <p>Paid on {formatDateTime(invoice.paid_at)}. Receipts are listed under Payments below.</p> : <p>Receipts are listed under Payments below.</p>}
            </Notice>
          ) : invoice.status === 'VOID' ? (
            <Notice tone="neutral" role="note" title="This invoice was cancelled">
              <p>Nothing is owed on it.</p>
            </Notice>
          ) : null}
          </div>
          <div className="stack-6">
            <Section title="Details">{facts}</Section>
            {ledgerSection}
            {paymentsSection}
          </div>
        </div>
      )}
    </PageBody>
  );
}
