'use client';

import type { MaintenanceCategory, Vendor } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { formatNumber } from '@/lib/format';
import { MAINTENANCE_CATEGORY_LABEL, VENDOR_STATUS, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { categoriesText, ratingText } from '@/features/vendors/vendor-text';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function VendorsPage() {
  return (
    <RoleGate roles={STAFF_ROLES}>
      <Vendors />
    </RoleGate>
  );
}

const columns: Column<Vendor>[] = [
  {
    key: 'name',
    header: 'Vendor',
    cell: (vendor) => (
      <>
        <Link href={routes.vendor(vendor.id)} className="strong">
          {vendor.business_name}
        </Link>
        <div className="small muted">{vendor.contact_name}</div>
      </>
    ),
  },
  { key: 'phone', header: 'Mobile', cell: (vendor) => <span className="num">{vendor.phone}</span>, hideOnPhone: true },
  { key: 'categories', header: 'Kinds of work', cell: (vendor) => categoriesText(vendor) || <span className="muted">None recorded</span>, hideOnPhone: true },
  { key: 'rating', header: 'Rating', cell: (vendor) => (vendor.rating_count > 0 ? ratingText(vendor) : <span className="muted">No ratings yet</span>) },
  { key: 'jobs', header: 'Jobs done', align: 'right', cell: (vendor) => formatNumber(vendor.jobs_completed), hideOnPhone: true },
  { key: 'status', header: 'Status', cell: (vendor) => <StatusBadge info={lookup(VENDOR_STATUS, vendor.status)} /> },
];

function Vendors() {
  const [category, setCategory] = useState<MaintenanceCategory | ''>('');
  const [status, setStatus] = useState<Vendor['status'] | ''>('');
  const list = useList<Vendor>('/vendors', { category, status });
  const filtered = category !== '' || status !== '';

  const addButton = (
    <ButtonLink href={routes.vendorNew} variant="primary">
      Add vendor
    </ButtonLink>
  );

  return (
    <PageBody>
      <PageHeader title="Vendors" actions={addButton}>
        The plumbers, electricians and other contractors you send quotation requests and work orders to.
      </PageHeader>
      <FilterBar>
        <SelectField label="Kind of work" name="category" value={category} onChange={setCategory} options={optionsOf(MAINTENANCE_CATEGORY_LABEL)} placeholder="All kinds" />
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(VENDOR_STATUS)} placeholder="All statuses" />
      </FilterBar>
      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No vendors match these filters">
              <p>Choose another kind of work or status to see more.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No vendors yet" action={addButton}>
              <p>Add the contractors you already work with. Each one gets a sign-in on their mobile number, where they receive quotation requests and work orders.</p>
            </EmptyState>
          )
        }
      >
        {(items) => <DataTable caption="Vendors" columns={columns} rows={items} rowKey={(vendor) => vendor.id} />}
      </ListView>
    </PageBody>
  );
}
