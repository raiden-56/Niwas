'use client';

import type { Lease, LeaseStatus, Role } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/lib/auth';
import { formatPeriod } from '@/lib/format';
import { LEASE_STATUS, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES, isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { Money } from '@/components/ui/Facts';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

const LEASE_ROLES: Role[] = [...STAFF_ROLES, 'TENANT'];

export default function LeasesPage() {
  return (
    <RoleGate roles={LEASE_ROLES}>
      <Leases />
    </RoleGate>
  );
}

function columnsFor(staff: boolean): Column<Lease>[] {
  const columns: Column<Lease>[] = [
    {
      key: 'reference',
      header: 'Lease',
      cell: (lease) => (
        <Link href={routes.lease(lease.id)} className="strong">
          {lease.reference_no}
        </Link>
      ),
      nowrap: true,
    },
  ];
  if (staff) columns.push({ key: 'tenant', header: 'Tenant', cell: (lease) => lease.tenant_name });
  columns.push(
    {
      key: 'unit',
      header: 'Unit',
      cell: (lease) => lease.unit_label,
      hideOnPhone: staff,
    },
    { key: 'period', header: 'Period', cell: (lease) => formatPeriod(lease.start_date, lease.end_date), hideOnPhone: true },
    { key: 'rent', header: 'Monthly rent', align: 'right', cell: (lease) => <Money value={lease.rent_amount} currency={lease.currency} />, hideOnPhone: true },
    { key: 'status', header: 'Status', cell: (lease) => <StatusBadge info={lookup(LEASE_STATUS, lease.status)} /> },
  );
  return columns;
}

function Leases() {
  const me = useMe();
  const staff = isStaff(me.role);
  const [status, setStatus] = useState<LeaseStatus | ''>('');
  const list = useList<Lease>('/leases', { status });

  return (
    <PageBody>
      <PageHeader
        title={staff ? 'Leases' : 'Your lease'}
        actions={
          staff ? (
            <ButtonLink href={routes.leaseNew} variant="primary">
              Create lease
            </ButtonLink>
          ) : null
        }
      />
      <FilterBar>
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(LEASE_STATUS)} placeholder="All statuses" />
      </FilterBar>
      <ListView
        list={list}
        empty={
          status !== '' ? (
            <EmptyState title="No leases with this status">
              <p>Choose another status, or all statuses, to see more.</p>
            </EmptyState>
          ) : staff ? (
            <EmptyState
              title="No leases yet"
              action={
                <ButtonLink href={routes.leaseNew} variant="primary">
                  Create a lease
                </ButtonLink>
              }
            >
              <p>A lease joins an approved tenant to a vacant unit and sets the rent. Once it is active, rent invoices are issued on schedule.</p>
            </EmptyState>
          ) : (
            <EmptyState title="You do not have a lease yet">
              <p>Your property manager creates the lease once your application is approved. It will appear here.</p>
            </EmptyState>
          )
        }
      >
        {(items) => <DataTable caption="Leases" columns={columnsFor(staff)} rows={items} rowKey={(lease) => lease.id} />}
      </ListView>
    </PageBody>
  );
}
