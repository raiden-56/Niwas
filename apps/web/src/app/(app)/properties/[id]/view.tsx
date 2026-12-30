'use client';

import type { Member, Property, PropertyStatus, Unit } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, errorMessage, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatInstantDate, plural } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { stateName } from '@/lib/india';
import { FURNISHING_LABEL, OCCUPANCY_STATUS, PROPERTY_STATUS, PROPERTY_TYPE_LABEL, UNIT_TYPE_LABEL, label, lookup } from '@/lib/labels';
import { useList, useRecord } from '@/lib/query';
import { STAFF_ROLES, isOwnerLike } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { PropertyForm } from '@/features/properties/PropertyForm';
import { UnitForm } from '@/features/properties/UnitForm';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, ConfirmForm, type PanelAction } from '@/components/ui/ActionPanel';
import { Button } from '@/components/ui/Button';
import { Facts, Money } from '@/components/ui/Facts';
import { RadioGroupField, SelectField } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { EmptyState, ListView, QueryView } from '@/components/ui/States';
import { LiveMessage, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function PropertyPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <PropertyDetail id={id} />
    </RoleGate>
  );
}

function PropertyDetail({ id }: { id: string }) {
  const query = useRecord<Property>(`/properties/${seg(id)}`);
  return <QueryView query={query}>{(property) => <PropertyView property={property} onChange={query.setData} />}</QueryView>;
}

/** The moves the API accepts for a property's status, with the wording for each. */
const STATUS_MOVES: Record<PropertyStatus, { to: PropertyStatus; label: string; message: string }[]> = {
  DRAFT: [{ to: 'ACTIVE', label: 'Make active', message: 'An active property can have leases, invoices and maintenance requests.' }],
  ACTIVE: [{ to: 'INACTIVE', label: 'Make inactive', message: 'An inactive property stays on record but is not used for new leases.' }],
  INACTIVE: [
    { to: 'ACTIVE', label: 'Make active again', message: 'The property becomes available for leases again.' },
    { to: 'ARCHIVED', label: 'Archive', message: 'Archiving is for properties you no longer manage. It cannot be undone here.' },
  ],
  ARCHIVED: [],
};

function PropertyView({ property, onChange }: { property: Property; onChange: (property: Property) => void }) {
  const me = useMe();
  const ownerLike = isOwnerLike(me.role);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const address = [property.address_line1, property.address_line2, property.locality, property.city, stateName(property.state_code), property.postal_code].filter(Boolean).join(', ');

  const actions: PanelAction[] = STATUS_MOVES[property.status].map((move) => ({
    key: `status-${move.to}`,
    label: move.label,
    variant: move.to === 'ARCHIVED' ? 'danger' : 'secondary',
    render: (done) => (
      <ConfirmForm
        message={move.message}
        submitLabel={move.label}
        variant={move.to === 'ARCHIVED' ? 'danger' : 'primary'}
        onSubmit={async () => {
          onChange(await api.put<Property>(`/properties/${seg(property.id)}`, { status: move.to }, { ifMatch: property.version }));
          setMessage(`The property is now ${lookup(PROPERTY_STATUS, move.to).label.toLowerCase()}.`);
          done();
        }}
      />
    ),
  }));

  return (
    <PageBody>
      <PageHeader
        title={property.name}
        eyebrow={property.reference_no}
        back={{ href: routes.properties, label: 'Properties' }}
        meta={<StatusBadge info={lookup(PROPERTY_STATUS, property.status)} />}
      />
      <LiveMessage message={message} />

      <div className="split">
        <div className="split-side">
          <ActionPanel title="Status" actions={actions} empty="This property is archived. Its status can no longer change." />
          <ManagersPanel property={property} canEdit={ownerLike} onChange={onChange} />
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
                <PropertyForm
                  property={property}
                  onSaved={(saved) => {
                    onChange(saved);
                    setEditing(false);
                    setMessage('The property details were saved.');
                  }}
                  onCancel={() => setEditing(false)}
                />
              </Card>
            ) : (
              <Facts
                items={[
                  { label: 'Type', value: label(PROPERTY_TYPE_LABEL, property.type) },
                  { label: 'Units', value: `${plural(property.units_count, 'unit')}, ${property.occupied_units_count} occupied` },
                  { label: 'Address', value: address, wide: true },
                  { label: 'Added on', value: formatInstantDate(property.created_at) },
                ]}
              />
            )}
          </Section>

          <UnitsSection propertyId={property.id} />
        </div>

      </div>
    </PageBody>
  );
}

// -------------------------------------------------------------------------------------------------
// Units
// -------------------------------------------------------------------------------------------------

function UnitsSection({ propertyId }: { propertyId: string }) {
  const units = useList<Unit>(`/properties/${seg(propertyId)}/units`);
  // 'new' while adding, a unit id while editing that unit, null otherwise.
  const [open, setOpen] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const editingUnit = open && open !== 'new' ? units.items.find((unit) => unit.id === open) : undefined;

  const columns: Column<Unit>[] = [
    { key: 'number', header: 'Unit', cell: (unit) => <span className="strong">{unit.unit_number}</span>, nowrap: true },
    {
      key: 'type',
      header: 'Type',
      cell: (unit) => (
        <>
          {label(UNIT_TYPE_LABEL, unit.type)}
          {unit.furnishing ? <div className="small muted">{label(FURNISHING_LABEL, unit.furnishing)}</div> : null}
        </>
      ),
    },
    { key: 'floor', header: 'Floor', align: 'right', cell: (unit) => (unit.floor_level === null ? '–' : unit.floor_level === 0 ? 'Ground' : unit.floor_level), hideOnPhone: true },
    { key: 'area', header: 'Area (sq ft)', align: 'right', cell: (unit) => unit.carpet_area_sqft ?? '–', hideOnPhone: true },
    { key: 'rent', header: 'Expected rent', align: 'right', cell: (unit) => <Money value={unit.expected_rent_amount} currency={unit.currency} /> },
    {
      key: 'occupancy',
      header: 'Occupancy',
      cell: (unit) => (
        <>
          <StatusBadge info={lookup(OCCUPANCY_STATUS, unit.occupancy_status)} />
          {unit.current_lease ? (
            <div className="small">
              <Link href={routes.lease(unit.current_lease.id)}>{unit.current_lease.tenant_name}</Link>
            </div>
          ) : null}
        </>
      ),
    },
    {
      key: 'edit',
      header: 'Edit',
      cell: (unit) => (
        <Button variant="quiet" size="sm" onClick={() => setOpen(unit.id)}>
          Edit<span className="visually-hidden"> unit {unit.unit_number}</span>
        </Button>
      ),
    },
  ];

  return (
    <Section
      title="Units"
      actions={
        open === null ? (
          <Button size="sm" variant="primary" onClick={() => setOpen('new')}>
            Add unit
          </Button>
        ) : null
      }
    >
      <div className="stack-4">
        <LiveMessage message={message} />
        {open === 'new' ? (
          <Card title="Add a unit">
            <UnitForm
              propertyId={propertyId}
              onCancel={() => setOpen(null)}
              onSaved={(unit) => {
                units.setItems((items) => [...items, unit]);
                setOpen(null);
                setMessage(`Unit ${unit.unit_number} was added.`);
              }}
            />
          </Card>
        ) : null}
        {editingUnit ? (
          <Card title={`Edit unit ${editingUnit.unit_number}`}>
            <UnitForm
              key={editingUnit.id}
              propertyId={propertyId}
              unit={editingUnit}
              onCancel={() => setOpen(null)}
              onSaved={(unit) => {
                units.setItems((items) => items.map((item) => (item.id === unit.id ? unit : item)));
                setOpen(null);
                setMessage(`Unit ${unit.unit_number} was saved.`);
              }}
            />
          </Card>
        ) : null}
        <ListView
          list={units}
          empty={
            open === 'new' ? null : (
              <EmptyState title="No units yet">
                <p>Add each flat, room, shop or office you let separately. A lease is always for one unit.</p>
              </EmptyState>
            )
          }
        >
          {(items) => <DataTable caption="Units in this property" columns={columns} rows={items} rowKey={(unit) => unit.id} />}
        </ListView>
      </div>
    </Section>
  );
}

// -------------------------------------------------------------------------------------------------
// Managers
// -------------------------------------------------------------------------------------------------

function ManagersPanel({ property, canEdit, onChange }: { property: Property; canEdit: boolean; onChange: (property: Property) => void }) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(userId: string) {
    setRemoving(userId);
    setError(null);
    try {
      onChange(await api.del<Property>(`/properties/${seg(property.id)}/assignments/${seg(userId)}`));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setRemoving(null);
    }
  }

  const actions: PanelAction[] = canEdit
    ? [
        {
          key: 'assign',
          label: 'Assign a manager',
          render: (done) => (
            <AssignManagerForm
              property={property}
              onAssigned={(updated) => {
                onChange(updated);
                done();
              }}
            />
          ),
        },
      ]
    : [];

  return (
    <>
      <Card title="Managers">
        {property.managers.length === 0 ? (
          <p className="muted small">No manager is assigned. {canEdit ? 'Assign one so they can handle rent and maintenance here.' : 'The owner can assign one.'}</p>
        ) : (
          <ul className="stack-3">
            {property.managers.map((manager) => (
              <li key={manager.user_id} className="spread">
                <span>
                  <span className="strong">{manager.full_name}</span>
                  <span className="small muted"> · {manager.role === 'PRIMARY' ? 'Primary' : 'Secondary'}</span>
                </span>
                {canEdit ? (
                  <Button variant="quiet" size="sm" busy={removing === manager.user_id} busyLabel="Removing…" disabled={removing !== null} onClick={() => void remove(manager.user_id)}>
                    Remove<span className="visually-hidden"> {manager.full_name}</span>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p className="small" role="alert">
            {error}
          </p>
        ) : null}
      </Card>
      {canEdit ? <ActionPanel title="Manager assignment" actions={actions} /> : null}
    </>
  );
}

function AssignManagerForm({ property, onAssigned }: { property: Property; onAssigned: (property: Property) => void }) {
  const members = useList<Member>('/members', { role: 'PROPERTY_MANAGER' });
  const idem = useIdempotencyKey();
  const [managerId, setManagerId] = useState('');
  const [role, setRole] = useState<'PRIMARY' | 'SECONDARY' | ''>(property.managers.some((manager) => manager.role === 'PRIMARY') ? 'SECONDARY' : 'PRIMARY');

  const form = useSubmit(async () => {
    const body = { manager_user_id: managerId, role };
    const updated = await api.post<Property>(`/properties/${seg(property.id)}/assignments`, body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    onAssigned(updated);
  });

  const assigned = new Set(property.managers.map((manager) => manager.user_id));
  const options = members.items
    .filter((member) => member.status === 'ACTIVE' || member.status === 'INVITED')
    .map((member) => ({
      value: member.user_id,
      label: assigned.has(member.user_id) ? `${member.full_name} (already assigned)` : member.status === 'INVITED' ? `${member.full_name} (invited)` : member.full_name,
    }));

  if (members.loading) return <p className="muted">Loading managers…</p>;
  if (members.error) return <p role="alert">{errorMessage(members.error)}</p>;
  if (options.length === 0) {
    return (
      <p className="small">
        There are no property managers in this organization yet. <Link href={routes.settings}>Invite one in Settings</Link>, then assign them here.
      </p>
    );
  }

  return (
    <Form form={form}>
      <SelectField label="Manager" name="manager_user_id" value={managerId} onChange={setManagerId} options={options} required />
      <RadioGroupField
        legend="Responsibility"
        name="role"
        value={role}
        onChange={setRole}
        required
        options={[
          { value: 'PRIMARY', label: 'Primary', description: 'The main contact for this property.' },
          { value: 'SECONDARY', label: 'Secondary', description: 'Covers when the primary manager is away.' },
        ]}
      />
      <FormActions>
        <SubmitButton busyLabel="Assigning…">Assign manager</SubmitButton>
      </FormActions>
    </Form>
  );
}
