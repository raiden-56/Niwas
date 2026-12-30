'use client';

import type { Lease, Tenant } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { formatInstantDate, formatPeriod } from '@/lib/format';
import { ID_TYPE_LABEL, KYC_STATUS, LEASE_STATUS, TENANT_STATUS, label, lookup } from '@/lib/labels';
import { useList, useRecord } from '@/lib/query';
import { STAFF_ROLES } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { newLeaseHref } from '@/features/leases/links';
import { ApplicationForm } from '@/features/tenants/ApplicationForm';
import { EditTenantForm } from '@/features/tenants/TenantForms';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, ReasonForm, type PanelAction } from '@/components/ui/ActionPanel';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Facts, Money } from '@/components/ui/Facts';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { ListView, QueryView } from '@/components/ui/States';
import { LiveMessage, Notice, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

export default function TenantPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={STAFF_ROLES}>
      <TenantDetail id={id} />
    </RoleGate>
  );
}

function TenantDetail({ id }: { id: string }) {
  const query = useRecord<Tenant>(`/tenants/${seg(id)}`);
  return <QueryView query={query}>{(tenant) => <TenantView tenant={tenant} onChange={query.setData} />}</QueryView>;
}

function TenantView({ tenant, onChange }: { tenant: Tenant; onChange: (tenant: Tenant) => void }) {
  // Which inline form is open in the main column, if any.
  const [open, setOpen] = useState<'edit' | 'application' | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const awaitingApplication = tenant.status === 'INVITED' || tenant.status === 'APPLICATION';
  const awaitingDecision = tenant.status === 'VERIFICATION';

  // Tenants carry no `allowed_actions`; the decision is offered while the application waits for
  // verification, and the API refuses it (409) in any other state.
  const actions: PanelAction[] = awaitingDecision
    ? [
        {
          key: 'approve',
          label: 'Approve application',
          variant: 'primary',
          render: (done) => (
            <ReasonForm
              label="Note"
              name="note"
              required={false}
              hint="Kept with the tenant's record, for example which document you were shown."
              intro="Approving means the tenant's identity and details have been checked. A lease can then be created for them."
              submitLabel="Approve"
              onSubmit={async (note) => {
                onChange(await api.post<Tenant>(`/tenants/${seg(tenant.id)}/approve`, { note: note || null }));
                setMessage('The application was approved. You can now create the lease.');
                done();
              }}
            />
          ),
        },
        {
          key: 'reject',
          label: 'Reject application',
          variant: 'danger',
          render: (done) => (
            <ReasonForm
              label="Reason for rejecting"
              name="note"
              hint="Kept with the tenant's record."
              submitLabel="Reject application"
              variant="danger"
              onSubmit={async (note) => {
                onChange(await api.post<Tenant>(`/tenants/${seg(tenant.id)}/reject`, { note }));
                setMessage('The application was rejected.');
                done();
              }}
            />
          ),
        },
      ]
    : [];

  const decisionEmpty = awaitingApplication
    ? 'The application has not been submitted yet. Approve or reject it once it has been.'
    : tenant.status === 'APPROVED'
      ? 'The application is approved. The next step is the lease.'
      : tenant.status === 'REJECTED'
        ? 'This application was rejected.'
        : 'There is no decision waiting for this tenant.';

  const identity = tenant.id_type && tenant.id_last4 ? `${label(ID_TYPE_LABEL, tenant.id_type)} ending in ${tenant.id_last4}` : tenant.id_type ? label(ID_TYPE_LABEL, tenant.id_type) : null;
  const emergency = [tenant.emergency_contact_name, tenant.emergency_contact_phone].filter(Boolean).join(', ');

  return (
    <PageBody>
      <PageHeader title={tenant.full_name} eyebrow={tenant.reference_no} back={{ href: routes.tenants, label: 'Tenants' }} meta={<StatusBadge info={lookup(TENANT_STATUS, tenant.status)} />} />
      <LiveMessage message={message} />

      {tenant.status === 'APPROVED' && !tenant.current_lease ? (
        <Notice tone="info" title="Approved and ready for a lease">
          <p>Choose a vacant unit and set the terms.</p>
          <p>
            <ButtonLink href={newLeaseHref({ tenantId: tenant.id })} variant="primary">
              Create lease
            </ButtonLink>
          </p>
        </Notice>
      ) : null}

      <div className="split">
        <div className="split-side">
          <ActionPanel title="Decision" actions={actions} empty={decisionEmpty} />
        </div>
        <div className="stack-6">
          <Section
            title="Contact"
            actions={
              open === null ? (
                <Button size="sm" onClick={() => setOpen('edit')}>
                  Edit details
                </Button>
              ) : null
            }
          >
            {open === 'edit' ? (
              <Card>
                <EditTenantForm
                  tenant={tenant}
                  onCancel={() => setOpen(null)}
                  onSaved={(saved) => {
                    onChange(saved);
                    setOpen(null);
                    setMessage("The tenant's details were saved.");
                  }}
                />
              </Card>
            ) : (
              <Facts
                items={[
                  { label: 'Mobile', value: <span className="num">{tenant.phone}</span> },
                  { label: 'Email', value: tenant.email },
                  { label: 'Added on', value: formatInstantDate(tenant.created_at) },
                  {
                    label: 'Current lease',
                    value: tenant.current_lease ? (
                      <>
                        <Link href={routes.lease(tenant.current_lease.id)}>{tenant.current_lease.reference_no}</Link>
                        <span className="muted"> · {tenant.current_lease.unit_label}</span>
                      </>
                    ) : (
                      'No lease'
                    ),
                  },
                ]}
              />
            )}
          </Section>

          <Section
            title="Application"
            description={awaitingApplication ? 'The tenant fills this in after signing in. You can also fill it in for them, for example from a paper form.' : undefined}
            actions={
              awaitingApplication && open === null ? (
                <Button size="sm" onClick={() => setOpen('application')}>
                  Fill in for the tenant
                </Button>
              ) : null
            }
          >
            {open === 'application' ? (
              <Card>
                <div className="stack-4">
                  <ApplicationForm
                    tenant={tenant}
                    forSelf={false}
                    onSubmitted={(updated) => {
                      onChange(updated);
                      setOpen(null);
                      setMessage('The application was submitted. It is now waiting for verification.');
                    }}
                  />
                  <div>
                    <Button variant="quiet" onClick={() => setOpen(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              </Card>
            ) : (
              <Facts
                items={[
                  { label: 'Identity document', value: identity ?? 'Not provided yet' },
                  { label: 'Identity check', value: <StatusBadge info={lookup(KYC_STATUS, tenant.kyc_status)} /> },
                  { label: 'Employer or business', value: tenant.employer_name },
                  { label: 'Emergency contact', value: emergency ? <span className="num">{emergency}</span> : null },
                  { label: 'Permanent address', value: tenant.permanent_address ? <span className="prose">{tenant.permanent_address}</span> : null, wide: true },
                  tenant.verification_note ? { label: 'Verification note', value: <span className="prose">{tenant.verification_note}</span>, wide: true } : null,
                ]}
              />
            )}
          </Section>

          <TenantLeases tenantId={tenant.id} canCreate={tenant.status === 'APPROVED'} />
        </div>

      </div>
    </PageBody>
  );
}

const leaseColumns: Column<Lease>[] = [
  { key: 'reference', header: 'Lease', cell: (lease) => <Link href={routes.lease(lease.id)}>{lease.reference_no}</Link>, nowrap: true },
  { key: 'unit', header: 'Unit', cell: (lease) => lease.unit_label },
  { key: 'period', header: 'Period', cell: (lease) => formatPeriod(lease.start_date, lease.end_date), hideOnPhone: true },
  { key: 'rent', header: 'Monthly rent', align: 'right', cell: (lease) => <Money value={lease.rent_amount} currency={lease.currency} />, hideOnPhone: true },
  { key: 'status', header: 'Status', cell: (lease) => <StatusBadge info={lookup(LEASE_STATUS, lease.status)} /> },
];

function TenantLeases({ tenantId, canCreate }: { tenantId: string; canCreate: boolean }) {
  const leases = useList<Lease>('/leases', { tenant_id: tenantId });
  return (
    <Section title="Leases">
      <ListView
        list={leases}
        empty={<p className="muted">{canCreate ? 'No lease yet. Create one from the notice at the top of this page.' : 'No lease yet. A lease can be created once the application is approved.'}</p>}
      >
        {(items) => <DataTable caption="Leases of this tenant" columns={leaseColumns} rows={items} rowKey={(lease) => lease.id} />}
      </ListView>
    </Section>
  );
}
