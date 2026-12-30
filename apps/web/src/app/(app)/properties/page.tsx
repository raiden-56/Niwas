'use client';

import type { Property, PropertyStatus } from '@pm/types';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/lib/auth';
import { useDebounced } from '@/lib/hooks';
import { PROPERTY_STATUS, PROPERTY_TYPE_LABEL, label, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES, isOwnerLike } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { SelectField, TextField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function PropertiesPage() {
  return (
    <RoleGate roles={STAFF_ROLES}>
      <Properties />
    </RoleGate>
  );
}

const columns: Column<Property>[] = [
  {
    key: 'name',
    header: 'Property',
    cell: (property) => (
      <>
        <Link href={routes.property(property.id)} className="strong">
          {property.name}
        </Link>
        <div className="small muted">{property.reference_no}</div>
      </>
    ),
  },
  { key: 'type', header: 'Type', cell: (property) => label(PROPERTY_TYPE_LABEL, property.type), hideOnPhone: true },
  {
    key: 'place',
    header: 'Location',
    cell: (property) => [property.locality, property.city].filter(Boolean).join(', '),
    hideOnPhone: true,
  },
  {
    key: 'units',
    header: 'Occupied',
    align: 'right',
    cell: (property) => `${property.occupied_units_count} of ${property.units_count}`,
  },
  {
    key: 'managers',
    header: 'Managed by',
    cell: (property) => (property.managers.length > 0 ? property.managers.map((manager) => manager.full_name).join(', ') : <span className="muted">No manager assigned</span>),
    hideOnPhone: true,
  },
  { key: 'status', header: 'Status', cell: (property) => <StatusBadge info={lookup(PROPERTY_STATUS, property.status)} /> },
];

function Properties() {
  const me = useMe();
  const canCreate = isOwnerLike(me.role);
  const [status, setStatus] = useState<PropertyStatus | ''>('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const list = useList<Property>('/properties', { status, q });
  const filtered = status !== '' || q !== '';

  return (
    <PageBody>
      <PageHeader
        title="Properties"
        actions={
          canCreate ? (
            <ButtonLink href={routes.propertyNew} variant="primary">
              Add property
            </ButtonLink>
          ) : null
        }
      />
      <FilterBar>
        <TextField label="Search" name="q" type="search" value={search} onChange={setSearch} placeholder="Name, locality or city" maxLength={80} hideOptional />
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(PROPERTY_STATUS)} placeholder="All statuses" />
      </FilterBar>
      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No properties match these filters">
              <p>Change the search or the status to see more.</p>
            </EmptyState>
          ) : canCreate ? (
            <EmptyState
              title="No properties yet"
              action={
                <ButtonLink href={routes.propertyNew} variant="primary">
                  Add your first property
                </ButtonLink>
              }
            >
              <p>Start by adding a property, then its units. Tenants and leases come after that.</p>
            </EmptyState>
          ) : (
            <EmptyState title="No properties are assigned to you">
              <p>Ask the owner to assign you as the manager of a property. It will appear here once they do.</p>
            </EmptyState>
          )
        }
      >
        {(items) => <DataTable caption="Properties" columns={columns} rows={items} rowKey={(property) => property.id} />}
      </ListView>
    </PageBody>
  );
}
