'use client';

import type { Tenant, TenantStatus } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { useDebounced } from '@/lib/hooks';
import { KYC_STATUS, TENANT_STATUS, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { SelectField, TextField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function TenantsPage() {
  return (
    <RoleGate roles={STAFF_ROLES}>
      <Tenants />
    </RoleGate>
  );
}

const columns: Column<Tenant>[] = [
  {
    key: 'name',
    header: 'Tenant',
    cell: (tenant) => (
      <>
        <Link href={routes.tenant(tenant.id)} className="strong">
          {tenant.full_name}
        </Link>
        <div className="small muted">{tenant.reference_no}</div>
      </>
    ),
  },
  { key: 'phone', header: 'Mobile', cell: (tenant) => <span className="num">{tenant.phone}</span>, hideOnPhone: true },
  { key: 'status', header: 'Status', cell: (tenant) => <StatusBadge info={lookup(TENANT_STATUS, tenant.status)} /> },
  { key: 'kyc', header: 'Identity check', cell: (tenant) => <StatusBadge info={lookup(KYC_STATUS, tenant.kyc_status)} />, hideOnPhone: true },
  {
    key: 'lease',
    header: 'Current lease',
    cell: (tenant) =>
      tenant.current_lease ? (
        <>
          <Link href={routes.lease(tenant.current_lease.id)}>{tenant.current_lease.reference_no}</Link>
          <div className="small muted">{tenant.current_lease.unit_label}</div>
        </>
      ) : (
        <span className="muted">No lease</span>
      ),
    hideOnPhone: true,
  },
];

function Tenants() {
  const [status, setStatus] = useState<TenantStatus | ''>('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const list = useList<Tenant>('/tenants', { status, q });
  const filtered = status !== '' || q !== '';

  return (
    <PageBody>
      <PageHeader
        title="Tenants"
        actions={
          <ButtonLink href={routes.tenantNew} variant="primary">
            Add tenant
          </ButtonLink>
        }
      />
      <FilterBar>
        <TextField label="Search" name="q" type="search" value={search} onChange={setSearch} placeholder="Name, mobile or reference" maxLength={80} hideOptional />
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(TENANT_STATUS)} placeholder="All statuses" />
      </FilterBar>
      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No tenants match these filters">
              <p>Change the search or the status to see more.</p>
            </EmptyState>
          ) : (
            <EmptyState
              title="No tenants yet"
              action={
                <ButtonLink href={routes.tenantNew} variant="primary">
                  Add your first tenant
                </ButtonLink>
              }
            >
              <p>Add a tenant with their name and mobile number. They can then sign in and fill in their application, and once approved you can create their lease.</p>
            </EmptyState>
          )
        }
      >
        {(items) => <DataTable caption="Tenants" columns={columns} rows={items} rowKey={(tenant) => tenant.id} />}
      </ListView>
    </PageBody>
  );
}
