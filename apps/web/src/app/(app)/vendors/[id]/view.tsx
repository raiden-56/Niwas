'use client';

import type { Vendor, WorkOrder } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import { VENDOR_STATUS, WORK_ORDER_STATUS, lookup } from '@/lib/labels';
import { useList, useRecord } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RateVendorForm } from '@/features/vendors/RateVendorForm';
import { VendorForm } from '@/features/vendors/VendorForm';
import { averageText, categoriesText } from '@/features/vendors/vendor-text';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, ConfirmForm, type PanelAction } from '@/components/ui/ActionPanel';
import { Button, type ButtonVariant } from '@/components/ui/Button';
import { Facts, Money, Stat, StatGrid } from '@/components/ui/Facts';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, ListView, QueryView } from '@/components/ui/States';
import { LiveMessage, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function VendorPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <VendorDetail id={id} />
    </RoleGate>
  );
}

function VendorDetail({ id }: { id: string }) {
  const query = useRecord<Vendor>(`/vendors/${seg(id)}`);
  return <QueryView query={query}>{(vendor) => <VendorView vendor={vendor} onChange={query.setData} />}</QueryView>;
}

type SettableStatus = 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';

interface StatusMove {
  to: SettableStatus;
  label: string;
  message: string;
  variant: ButtonVariant;
}

const SUSPEND: StatusMove = {
  to: 'SUSPENDED',
  label: 'Suspend',
  message: 'A suspended vendor keeps their record and history but is not offered new quotation requests or work orders until made active again.',
  variant: 'secondary',
};
const BLOCK: StatusMove = {
  to: 'BLOCKED',
  label: 'Block',
  message: 'A blocked vendor cannot be sent any new work. Use this when you have stopped working with them.',
  variant: 'danger',
};

/** Vendors carry no `allowed_actions`, so the moves offered follow the current status. The API has the final say. */
const STATUS_MOVES: Record<Vendor['status'], StatusMove[]> = {
  INVITED: [{ to: 'ACTIVE', label: 'Make active', message: 'The vendor can be sent quotation requests and work orders.', variant: 'primary' }, BLOCK],
  ACTIVE: [SUSPEND, BLOCK],
  SUSPENDED: [{ to: 'ACTIVE', label: 'Make active again', message: 'The vendor can be sent quotation requests and work orders again.', variant: 'primary' }, BLOCK],
  BLOCKED: [{ to: 'ACTIVE', label: 'Unblock', message: 'The vendor becomes active and can be sent work again.', variant: 'primary' }],
};

const workOrderColumns: Column<WorkOrder>[] = [
  {
    key: 'no',
    header: 'Work order',
    cell: (order) => (
      <>
        <Link href={routes.workOrder(order.id)} className="strong">
          {order.work_order_no}
        </Link>
        <div className="small muted">{order.title}</div>
      </>
    ),
  },
  { key: 'place', header: 'Property', cell: (order) => order.unit_label ?? order.property_name, hideOnPhone: true },
  { key: 'amount', header: 'Approved', align: 'right', cell: (order) => <Money value={order.approved_amount + order.variation_amount} currency={order.currency} />, hideOnPhone: true },
  { key: 'status', header: 'Status', cell: (order) => <StatusBadge info={lookup(WORK_ORDER_STATUS, order.status)} /> },
];

function VendorView({ vendor, onChange }: { vendor: Vendor; onChange: (vendor: Vendor) => void }) {
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const allWorkOrders = useList<WorkOrder>('/work-orders');
  const workOrders = { ...allWorkOrders, items: allWorkOrders.items.filter((order) => order.vendor_id === vendor.id) };

  const moves = STATUS_MOVES[vendor.status] ?? [];
  const actions: PanelAction[] = [
    {
      key: 'rate',
      label: 'Rate a completed job',
      render: (done) => (
        <RateVendorForm
          vendor={vendor}
          workOrders={workOrders}
          onRated={(updated) => {
            onChange(updated);
            setMessage('The rating was saved.');
            done();
          }}
        />
      ),
    },
    ...moves.map<PanelAction>((move) => ({
      key: `status-${move.to}`,
      label: move.label,
      variant: move.variant === 'danger' ? 'danger' : 'secondary',
      render: (done) => (
        <ConfirmForm
          message={move.message}
          submitLabel={move.label}
          variant={move.variant}
          onSubmit={async () => {
            onChange(await api.put<Vendor>(`/vendors/${seg(vendor.id)}`, { status: move.to }, { ifMatch: vendor.version }));
            setMessage(`The vendor is now ${lookup(VENDOR_STATUS, move.to).label.toLowerCase()}.`);
            done();
          }}
        />
      ),
    })),
  ];

  return (
    <PageBody>
      <PageHeader title={vendor.business_name} back={{ href: routes.vendors, label: 'Vendors' }} meta={<StatusBadge info={lookup(VENDOR_STATUS, vendor.status)} />} />
      <LiveMessage message={message} />

      <div className="split">
        <div className="split-side">
          <ActionPanel actions={actions} />
        </div>
        <div className="stack-6">
          <Section
            title="Details"
            actions={
              editing ? null : (
                <Button size="sm" onClick={() => setEditing(true)}>
                  Edit details
                </Button>
              )
            }
          >
            {editing ? (
              <Card>
                <VendorForm
                  vendor={vendor}
                  onSaved={(saved) => {
                    onChange(saved);
                    setEditing(false);
                    setMessage('The vendor details were saved.');
                  }}
                  onCancel={() => setEditing(false)}
                />
              </Card>
            ) : (
              <Facts
                items={[
                  { label: 'Contact person', value: vendor.contact_name },
                  { label: 'Mobile number', value: <span className="num">{vendor.phone}</span> },
                  { label: 'Email', value: vendor.email },
                  { label: 'GSTIN', value: vendor.gstin ? <span className="mono">{vendor.gstin}</span> : null },
                  { label: 'Kinds of work', value: categoriesText(vendor), wide: true },
                  { label: 'Areas served', value: vendor.service_areas.length > 0 ? vendor.service_areas.join(', ') : null, wide: true },
                ]}
              />
            )}
          </Section>

          <Section title="Ratings" description="Ratings are given by staff after a job, one per work order. Tenants rate the finished work on the request itself.">
            <StatGrid>
              <Stat label="Average rating" value={averageText(vendor)} />
              <Stat label="Ratings received" value={formatNumber(vendor.rating_count)} />
              <Stat label="Jobs completed" value={formatNumber(vendor.jobs_completed)} />
            </StatGrid>
          </Section>

          <Section title="Work orders">
            <ListView
              list={workOrders}
              empty={
                <EmptyState title="No work orders for this vendor yet">
                  <p>A work order is issued when one of this vendor&apos;s quotations is approved, or when a maintenance request is assigned to them directly.</p>
                </EmptyState>
              }
            >
              {(items) => <DataTable caption="Work orders for this vendor" columns={workOrderColumns} rows={items} rowKey={(order) => order.id} />}
            </ListView>
          </Section>
        </div>

      </div>
    </PageBody>
  );
}
