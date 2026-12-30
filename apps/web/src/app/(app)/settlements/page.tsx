'use client';

import type { Settlement } from '@pm/types';
import Link from 'next/link';
import { formatDateTime } from '@/lib/format';
import { SETTLEMENT_STATUS, lookup } from '@/lib/labels';
import { useList } from '@/lib/query';
import { OWNER_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { Money } from '@/components/ui/Facts';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function SettlementsPage() {
  return (
    <RoleGate roles={OWNER_ROLES}>
      <Settlements />
    </RoleGate>
  );
}

const columns: Column<Settlement>[] = [
  {
    key: 'payment',
    header: 'Payment',
    cell: (settlement) => (
      <Link href={routes.payment(settlement.payment_id)} className="strong">
        {settlement.payment_no}
      </Link>
    ),
    nowrap: true,
  },
  { key: 'gross', header: 'Gross', align: 'right', cell: (settlement) => <Money value={settlement.gross_amount} />, hideOnPhone: true },
  { key: 'platform', header: 'Platform fee', align: 'right', cell: (settlement) => <Money value={settlement.platform_fee_amount} />, hideOnPhone: true },
  { key: 'gateway', header: 'Gateway fee', align: 'right', cell: (settlement) => <Money value={settlement.gateway_fee_amount} />, hideOnPhone: true },
  { key: 'net', header: 'Net to you', align: 'right', cell: (settlement) => <Money value={settlement.net_amount} className="strong" /> },
  { key: 'status', header: 'Status', cell: (settlement) => <StatusBadge info={lookup(SETTLEMENT_STATUS, settlement.status)} /> },
  {
    key: 'reference',
    header: 'Bank reference',
    cell: (settlement) => (settlement.bank_reference ? <span className="mono">{settlement.bank_reference}</span> : <span className="muted">–</span>),
    hideOnPhone: true,
  },
  {
    key: 'settled',
    header: 'Settled',
    cell: (settlement) => (settlement.settled_at ? formatDateTime(settlement.settled_at) : <span className="muted">Not yet</span>),
    hideOnPhone: true,
    nowrap: true,
  },
];

function Settlements() {
  const list = useList<Settlement>('/settlements');
  return (
    <PageBody>
      <PageHeader title="Settlements">
        What reaches your bank account from each online payment: the amount the tenant paid, less the platform fee and the payment gateway&apos;s fee.
      </PageHeader>
      <ListView
        list={list}
        empty={
          <EmptyState title="No settlements yet">
            <p>A settlement appears here after a tenant pays an invoice online and the payment is captured. Payments recorded by hand, such as cash or a bank transfer, are not settled through the platform.</p>
          </EmptyState>
        }
      >
        {(items) => <DataTable caption="Settlements" columns={columns} rows={items} rowKey={(settlement) => settlement.id} />}
      </ListView>
    </PageBody>
  );
}
