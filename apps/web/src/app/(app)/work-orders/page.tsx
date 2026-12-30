'use client';

import type { Role, WorkOrder, WorkOrderStatus } from '@pm/types';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useMe } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { VENDOR_PAYMENT_STATUS, WORK_ORDER_STATUS, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { agreedAmount, isActiveWorkOrder, workOrderRow } from '@/features/work-orders/helpers';
import { RoleGate } from '@/components/shell/AppShell';
import { Money, RowList } from '@/components/ui/Facts';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { Badge, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

const WORK_ORDER_ROLES: Role[] = [...STAFF_ROLES, 'VENDOR'];

export default function WorkOrdersPage() {
  const me = useMe();
  return <RoleGate roles={WORK_ORDER_ROLES}>{me.role === 'VENDOR' ? <VendorWorkOrders /> : <StaffWorkOrders />}</RoleGate>;
}

function StatusFilter({ value, onChange }: { value: WorkOrderStatus | ''; onChange: (value: WorkOrderStatus | '') => void }) {
  return (
    <FilterBar>
      <SelectField label="Status" name="status" value={value} onChange={onChange} options={optionsOf(WORK_ORDER_STATUS)} placeholder="All statuses" hideOptional />
    </FilterBar>
  );
}

// -------------------------------------------------------------------------------------------------
// Staff: a ledger of every work order in their scope
// -------------------------------------------------------------------------------------------------

function StaffWorkOrders() {
  const [status, setStatus] = useState<WorkOrderStatus | ''>('');
  const list = useList<WorkOrder>('/work-orders', { status });

  const columns = useMemo<Column<WorkOrder>[]>(
    () => [
      {
        key: 'work_order',
        header: 'Work order',
        cell: (workOrder) => (
          <>
            <Link href={routes.workOrder(workOrder.id)} className="strong nowrap">
              {workOrder.work_order_no}
            </Link>
            <div className="small muted">{workOrder.title}</div>
          </>
        ),
      },
      {
        key: 'place',
        header: 'Property',
        cell: (workOrder) => workOrder.unit_label || workOrder.property_name,
        hideOnPhone: true,
      },
      { key: 'vendor', header: 'Vendor', cell: (workOrder) => <Link href={routes.vendor(workOrder.vendor_id)}>{workOrder.vendor_name}</Link>, hideOnPhone: true },
      {
        key: 'status',
        header: 'Status',
        cell: (workOrder) => (
          <>
            <StatusBadge info={lookup(WORK_ORDER_STATUS, workOrder.status)} />
            {workOrder.variations.some((variation) => variation.status === 'REQUESTED') ? (
              <div className="small">
                <Badge tone="warn">Variation to decide</Badge>
              </div>
            ) : null}
          </>
        ),
      },
      {
        key: 'scheduled',
        header: 'Scheduled start',
        cell: (workOrder) => (workOrder.scheduled_start_at ? formatDateTime(workOrder.scheduled_start_at) : <span className="muted">Not scheduled</span>),
        hideOnPhone: true,
        nowrap: true,
      },
      { key: 'agreed', header: 'Agreed', align: 'right', cell: (workOrder) => <Money value={agreedAmount(workOrder)} currency={workOrder.currency} /> },
      { key: 'paid', header: 'Paid', align: 'right', cell: (workOrder) => <Money value={workOrder.paid_amount} currency={workOrder.currency} />, hideOnPhone: true },
      { key: 'payment', header: 'Payment', cell: (workOrder) => <StatusBadge info={lookup(VENDOR_PAYMENT_STATUS, workOrder.payment_status)} />, hideOnPhone: true },
    ],
    [],
  );

  return (
    <PageBody>
      <PageHeader title="Work orders">Jobs issued to vendors, from the day they are issued to the day they are paid.</PageHeader>
      <StatusFilter value={status} onChange={setStatus} />
      <ListView
        list={list}
        empty={
          status !== '' ? (
            <EmptyState title="No work orders with this status">
              <p>Choose “All statuses” to see every work order.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No work orders yet">
              <p>A work order is issued when a quotation is approved on a maintenance request, or when a vendor is assigned to one directly. Start from the maintenance request.</p>
              <p>
                <Link href={routes.maintenance}>Go to maintenance</Link>
              </p>
            </EmptyState>
          )
        }
      >
        {(items) => <DataTable caption="Work orders" columns={columns} rows={items} rowKey={(workOrder) => workOrder.id} />}
      </ListView>
    </PageBody>
  );
}

// -------------------------------------------------------------------------------------------------
// Vendor: their own jobs, as a list that reads well on a phone
// -------------------------------------------------------------------------------------------------

function VendorWorkOrders() {
  const [status, setStatus] = useState<WorkOrderStatus | ''>('');
  const list = useList<WorkOrder>('/work-orders', { status });
  const now = useNow();

  return (
    <PageBody>
      <PageHeader title="Work orders">Jobs that have been given to you.</PageHeader>
      <StatusFilter value={status} onChange={setStatus} />
      <ListView
        list={list}
        empty={
          status !== '' ? (
            <EmptyState title="No work orders with this status">
              <p>Choose “All statuses” to see every job.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No work orders yet">
              <p>When one of your quotations is approved, or a property manager assigns a job to you directly, the work order appears here for you to accept.</p>
            </EmptyState>
          )
        }
      >
        {(items) => {
          const active = items.filter(isActiveWorkOrder);
          const finished = items.filter((item) => !isActiveWorkOrder(item));
          return (
            <>
              {active.length > 0 ? (
                <Section title="To do">
                  <RowList label="Work orders to do" items={active.map((item) => workOrderRow(item, now))} />
                </Section>
              ) : null}
              {finished.length > 0 ? (
                <Section title={active.length > 0 ? 'Finished or closed' : 'Work orders'}>
                  <RowList label="Finished or closed work orders" items={finished.map((item) => workOrderRow(item, now))} />
                </Section>
              ) : null}
            </>
          );
        }}
      </ListView>
    </PageBody>
  );
}
