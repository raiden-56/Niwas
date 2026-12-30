'use client';

import type { Invoice, InvoiceStatus, Property } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/lib/auth';
import { formatDate, formatMoney, formatPeriod } from '@/lib/format';
import { INVOICE_STATUS, INVOICE_TYPE_LABEL, label, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RENT_ROLES } from '@/features/rent/payments';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { Money, RowList } from '@/components/ui/Facts';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function InvoicesPage() {
  return (
    <RoleGate roles={RENT_ROLES}>
      <Invoices />
    </RoleGate>
  );
}

const staffColumns: Column<Invoice>[] = [
  {
    key: 'invoice',
    header: 'Invoice',
    cell: (invoice) => (
      <>
        <Link href={routes.invoice(invoice.id)} className="strong">
          {invoice.invoice_no}
        </Link>
        <div className="small muted">{invoice.period_start && invoice.period_end ? formatPeriod(invoice.period_start, invoice.period_end) : label(INVOICE_TYPE_LABEL, invoice.type)}</div>
      </>
    ),
  },
  { key: 'tenant', header: 'Tenant', cell: (invoice) => invoice.tenant_name },
  {
    key: 'unit',
    header: 'Unit',
    cell: (invoice) => invoice.unit_label,
    hideOnPhone: true,
  },
  { key: 'due', header: 'Due', cell: (invoice) => formatDate(invoice.due_date), nowrap: true, hideOnPhone: true },
  { key: 'total', header: 'Total', align: 'right', cell: (invoice) => <Money value={invoice.total_amount} currency={invoice.currency} />, hideOnPhone: true },
  { key: 'balance', header: 'Balance', align: 'right', cell: (invoice) => <Money value={invoice.balance_amount} currency={invoice.currency} /> },
  { key: 'status', header: 'Status', cell: (invoice) => <StatusBadge info={lookup(INVOICE_STATUS, invoice.status)} /> },
];

function Invoices() {
  const me = useMe();
  const staff = isStaff(me.role);
  const [status, setStatus] = useState<InvoiceStatus | ''>('');
  const [propertyId, setPropertyId] = useState('');
  const list = useList<Invoice>('/invoices', { status, property_id: staff ? propertyId : '' });
  const properties = useList<Property>(staff ? '/properties' : null);
  const filtered = status !== '' || propertyId !== '';

  return (
    <PageBody>
      <PageHeader title={staff ? 'Rent invoices' : 'Rent'}>{staff ? null : 'Your rent invoices. Open one to see what it covers and to pay it.'}</PageHeader>
      <FilterBar>
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(INVOICE_STATUS)} placeholder="All statuses" />
        {staff ? (
          <SelectField
            label="Property"
            name="property_id"
            value={propertyId}
            onChange={setPropertyId}
            options={properties.items.map((property) => ({ value: property.id, label: property.name }))}
            placeholder="All properties"
          />
        ) : null}
      </FilterBar>
      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No invoices match these filters">
              <p>Change the status{staff ? ' or the property' : ''} to see more.</p>
            </EmptyState>
          ) : staff ? (
            <EmptyState title="No invoices yet" action={<ButtonLink href={routes.leases}>Go to leases</ButtonLink>}>
              <p>Rent invoices are issued automatically a few days before each due date, once a lease is active. Activate a lease to start billing.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No rent invoices yet">
              <p>Your first invoice will appear here a few days before your rent is due. You will also get a notification.</p>
            </EmptyState>
          )
        }
      >
        {(items) =>
          staff ? (
            <DataTable caption="Rent invoices" columns={staffColumns} rows={items} rowKey={(invoice) => invoice.id} />
          ) : (
            <RowList
              label="Your rent invoices"
              items={items.map((invoice) => ({
                key: invoice.id,
                href: routes.invoice(invoice.id),
                title: invoice.period_start && invoice.period_end ? formatPeriod(invoice.period_start, invoice.period_end) : `${label(INVOICE_TYPE_LABEL, invoice.type)} invoice`,
                detail: tenantDetail(invoice),
                aside: (
                  <>
                    <Money value={invoice.balance_amount > 0 ? invoice.balance_amount : invoice.total_amount} currency={invoice.currency} />
                    <StatusBadge info={lookup(INVOICE_STATUS, invoice.status)} />
                  </>
                ),
              }))}
            />
          )
        }
      </ListView>
    </PageBody>
  );
}

/** The second line of a tenant's invoice row: number, due date, and progress when partly paid. */
function tenantDetail(invoice: Invoice): string {
  const parts = [invoice.invoice_no, `Due ${formatDate(invoice.due_date)}`];
  if (invoice.status === 'PARTIALLY_PAID') parts.push(`${formatMoney(invoice.amount_paid, invoice.currency)} paid so far`);
  return parts.join(' · ');
}
