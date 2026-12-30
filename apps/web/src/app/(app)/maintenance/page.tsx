'use client';

import type { MaintenanceRequest, MaintenanceStatus, Priority, Property, Role } from '@pm/types';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useMe } from '@/lib/auth';
import { formatInstantDate, timeAgo } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { MAINTENANCE_CATEGORY_LABEL, MAINTENANCE_STATUS, PRIORITY, label, lookup, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { requestStatus, slaReading } from '@/features/maintenance/helpers';
import { RoleGate } from '@/components/shell/AppShell';
import { ButtonLink } from '@/components/ui/Button';
import { RowList } from '@/components/ui/Facts';
import { CheckboxField, SelectField } from '@/components/ui/Field';
import { FilterBar } from '@/components/ui/Filters';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, ListView } from '@/components/ui/States';
import { Badge, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

const LIST_ROLES: Role[] = [...STAFF_ROLES, 'TENANT'];

export default function MaintenancePage() {
  const me = useMe();
  return <RoleGate roles={LIST_ROLES}>{me.role === 'TENANT' ? <TenantRequests /> : <StaffRequests />}</RoleGate>;
}

// -------------------------------------------------------------------------------------------------
// Staff: a filterable table
// -------------------------------------------------------------------------------------------------

function StaffRequests() {
  const [status, setStatus] = useState<MaintenanceStatus | ''>('');
  const [priority, setPriority] = useState<Priority | ''>('');
  const [propertyId, setPropertyId] = useState('');
  const [openOnly, setOpenOnly] = useState(true);
  const now = useNow();

  const properties = useList<Property>('/properties');
  // A chosen status is more specific than "open only", so the two are not sent together.
  const list = useList<MaintenanceRequest>('/maintenance', {
    status,
    priority,
    property_id: propertyId,
    open: openOnly && status === '' ? true : undefined,
  });
  const filtered = status !== '' || priority !== '' || propertyId !== '';

  const columns = useMemo<Column<MaintenanceRequest>[]>(
    () => [
      {
        key: 'request',
        header: 'Request',
        cell: (request) => (
          <>
            <Link href={routes.maintenanceRequest(request.id)} className="strong">
              {request.title}
            </Link>
            <div className="small muted">
              {request.reference_no}
              {request.is_emergency ? ' · Emergency' : ''}
            </div>
          </>
        ),
      },
      {
        key: 'place',
        header: 'Property',
        cell: (request) => request.unit_label || request.property_name,
        hideOnPhone: true,
      },
      { key: 'category', header: 'Category', cell: (request) => label(MAINTENANCE_CATEGORY_LABEL, request.category), hideOnPhone: true },
      {
        key: 'priority',
        header: 'Priority',
        cell: (request) => (request.priority ? <StatusBadge info={lookup(PRIORITY, request.priority)} /> : <span className="muted">Not set</span>),
        hideOnPhone: true,
      },
      { key: 'status', header: 'Status', cell: (request) => <StatusBadge info={lookup(MAINTENANCE_STATUS, request.status)} /> },
      {
        key: 'sla',
        header: 'Resolve by',
        cell: (request) => {
          const reading = slaReading(request, now);
          if (!reading) return <span className="muted">–</span>;
          return reading.breached ? <Badge tone="danger">{reading.text}</Badge> : reading.text;
        },
        nowrap: true,
      },
      {
        key: 'vendor',
        header: 'Vendor',
        cell: (request) => request.assigned_vendor_name ?? <span className="muted">None yet</span>,
        hideOnPhone: true,
      },
      { key: 'raised', header: 'Raised', cell: (request) => timeAgo(request.created_at, now), hideOnPhone: true, nowrap: true },
    ],
    [now],
  );

  return (
    <PageBody>
      <PageHeader
        title="Maintenance"
        actions={
          <ButtonLink href={routes.maintenanceNew} variant="primary">
            New request
          </ButtonLink>
        }
      />
      <FilterBar>
        <SelectField label="Status" name="status" value={status} onChange={setStatus} options={optionsOf(MAINTENANCE_STATUS)} placeholder="All statuses" />
        <SelectField label="Priority" name="priority" value={priority} onChange={setPriority} options={optionsOf(PRIORITY)} placeholder="All priorities" />
        <SelectField
          label="Property"
          name="property_id"
          value={propertyId}
          onChange={setPropertyId}
          options={properties.items.map((property) => ({ value: property.id, label: property.name }))}
          placeholder="All properties"
        />
        <CheckboxField
          label="Open only"
          name="open"
          checked={openOnly && status === ''}
          onChange={setOpenOnly}
          disabled={status !== ''}
          hint={status !== '' ? 'Not used while a status is chosen.' : 'Leaves out closed and cancelled requests.'}
        />
      </FilterBar>
      <ListView
        list={list}
        empty={
          filtered ? (
            <EmptyState title="No requests match these filters">
              <p>Change the status, priority or property to see more.</p>
            </EmptyState>
          ) : openOnly ? (
            <EmptyState
              title="No open requests"
              action={
                <ButtonLink href={routes.maintenanceNew} variant="primary">
                  New request
                </ButtonLink>
              }
            >
              <p>Nothing is waiting on maintenance. Untick “Open only” to see closed and cancelled requests, or raise a new one.</p>
            </EmptyState>
          ) : (
            <EmptyState
              title="No maintenance requests yet"
              action={
                <ButtonLink href={routes.maintenanceNew} variant="primary">
                  New request
                </ButtonLink>
              }
            >
              <p>Requests raised by tenants appear here on their own. You can also raise one yourself, for example after an inspection.</p>
            </EmptyState>
          )
        }
      >
        {(items) => <DataTable caption="Maintenance requests" columns={columns} rows={items} rowKey={(request) => request.id} />}
      </ListView>
    </PageBody>
  );
}

// -------------------------------------------------------------------------------------------------
// Tenant: their own requests, as a list that reads well on a phone
// -------------------------------------------------------------------------------------------------

function TenantRequests() {
  const me = useMe();
  const [includeClosed, setIncludeClosed] = useState(false);
  const list = useList<MaintenanceRequest>('/maintenance', { open: includeClosed ? undefined : true });

  return (
    <PageBody>
      <PageHeader
        title="Requests"
        actions={
          <ButtonLink href={routes.maintenanceNew} variant="primary">
            Report a problem
          </ButtonLink>
        }
      >
        Repairs and problems you have reported in your home.
      </PageHeader>
      <CheckboxField label="Also show closed and cancelled requests" name="include_closed" checked={includeClosed} onChange={setIncludeClosed} />
      <ListView
        list={list}
        empty={
          <EmptyState
            title={includeClosed ? 'You have not reported anything yet' : 'No open requests'}
            action={
              <ButtonLink href={routes.maintenanceNew} variant="primary">
                Report a problem
              </ButtonLink>
            }
          >
            <p>If something in your home needs fixing, report it here. Say where it is and add a photo if you can; your property manager is told straight away.</p>
          </EmptyState>
        }
      >
        {(items) => (
          <RowList
            label="Your requests"
            items={items.map((request) => ({
              key: request.id,
              href: routes.maintenanceRequest(request.id),
              title: request.title,
              detail: `${label(MAINTENANCE_CATEGORY_LABEL, request.category)} · Reported ${formatInstantDate(request.created_at)}`,
              aside: <StatusBadge info={requestStatus(request.status, me.role)} />,
            }))}
          />
        )}
      </ListView>
    </PageBody>
  );
}
