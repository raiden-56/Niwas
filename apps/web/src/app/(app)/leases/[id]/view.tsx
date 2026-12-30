'use client';

import type { Lease, LeaseAction, RentScheduleItem, Role } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate, formatInstantDate, formatPeriod, plural } from '@/lib/format';
import { LEASE_STATUS, SCHEDULE_STATUS, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { STAFF_ROLES, isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { EndLeaseForm, NoticeForm } from '@/features/leases/ActionForms';
import { EditTermsForm } from '@/features/leases/EditTermsForm';
import { describeLateFee } from '@/features/leases/terms';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, ConfirmForm, ReasonForm, type PanelAction } from '@/components/ui/ActionPanel';
import { Button } from '@/components/ui/Button';
import { Facts, Money } from '@/components/ui/Facts';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { LiveMessage, StatusBadge } from '@/components/ui/Status';
import { DataTable, type Column } from '@/components/ui/Table';

const LEASE_ROLES: Role[] = [...STAFF_ROLES, 'TENANT'];

export default function LeasePage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={LEASE_ROLES}>
      <LeaseDetail id={id} />
    </RoleGate>
  );
}

function LeaseDetail({ id }: { id: string }) {
  const query = useRecord<Lease>(`/leases/${seg(id)}`);
  return (
    <QueryView query={query}>
      {(lease) => (
        <LeaseView
          lease={lease}
          onChange={(updated) => {
            // Action responses may leave out the schedule; keep the one on screen, then refresh it.
            query.setData({ ...updated, schedule: updated.schedule ?? lease.schedule });
            void query.reload();
          }}
        />
      )}
    </QueryView>
  );
}

function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  const suffix = day % 10 === 1 ? 'st' : day % 10 === 2 ? 'nd' : day % 10 === 3 ? 'rd' : 'th';
  return `${day}${suffix}`;
}

function LeaseView({ lease, onChange }: { lease: Lease; onChange: (lease: Lease) => void }) {
  const me = useMe();
  const staff = isStaff(me.role);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Every button on this screen exists only because the API listed its action.
  const allowed = new Set<LeaseAction>(lease.allowed_actions ?? []);
  const base = `/leases/${seg(lease.id)}`;

  function finish(updated: Lease, text: string, done: () => void) {
    onChange(updated);
    setMessage(text);
    done();
  }

  const actions: PanelAction[] = [];
  if (allowed.has('send_for_signature')) {
    actions.push({
      key: 'send_for_signature',
      label: 'Send for signature',
      variant: 'primary',
      render: (done) => (
        <ConfirmForm
          message="Records that the agreement has gone to the tenant to sign. The lease waits for the signed copy."
          submitLabel="Send for signature"
          onSubmit={async () => finish(await api.post<Lease>(`${base}/send-for-signature`), 'The lease is now waiting for signature.', done)}
        />
      ),
    });
  }
  if (allowed.has('sign')) {
    actions.push({
      key: 'sign',
      label: 'Mark as signed',
      variant: 'primary',
      render: (done) => (
        <ConfirmForm
          message="Records that the signed agreement has been received from the tenant."
          submitLabel="Mark as signed"
          onSubmit={async () => finish(await api.post<Lease>(`${base}/sign`), 'The lease is marked as signed.', done)}
        />
      ),
    });
  }
  if (allowed.has('activate')) {
    actions.push({
      key: 'activate',
      label: 'Activate',
      variant: 'primary',
      render: (done) => (
        <ConfirmForm
          message="The lease becomes active: the unit is marked occupied, the rent schedule is drawn up and invoices are issued as each one falls due."
          submitLabel="Activate lease"
          onSubmit={async () => finish(await api.post<Lease>(`${base}/activate`), 'The lease is now active.', done)}
        />
      ),
    });
  }
  if (allowed.has('notice')) {
    actions.push({
      key: 'notice',
      label: 'Give notice',
      render: (done) => <NoticeForm lease={lease} onDone={(updated) => finish(updated, 'Notice was recorded.', done)} />,
    });
  }
  if (allowed.has('end')) {
    actions.push({
      key: 'end',
      label: 'End lease',
      render: (done) => (
        <EndLeaseForm
          lease={lease}
          path="end"
          intro="Use this when the tenancy finishes as agreed, at the end of the term or after notice. The unit becomes vacant."
          submitLabel="End lease"
          onDone={(updated) => finish(updated, 'The lease has ended.', done)}
        />
      ),
    });
  }
  if (allowed.has('terminate')) {
    actions.push({
      key: 'terminate',
      label: 'Terminate',
      variant: 'danger',
      render: (done) => (
        <EndLeaseForm
          lease={lease}
          path="terminate"
          intro="Use this to end the lease early, for example after a breach. It cannot be undone here."
          submitLabel="Terminate lease"
          variant="danger"
          onDone={(updated) => finish(updated, 'The lease was terminated.', done)}
        />
      ),
    });
  }
  if (allowed.has('cancel')) {
    actions.push({
      key: 'cancel',
      label: 'Cancel lease',
      variant: 'danger',
      render: (done) => (
        <ReasonForm
          label="Reason for cancelling"
          intro="Cancelling withdraws a lease that has not started. The unit stays vacant."
          hint="Kept with the lease and in the audit log."
          submitLabel="Cancel lease"
          variant="danger"
          onSubmit={async (reason) => finish(await api.post<Lease>(`${base}/cancel`, { reason }), 'The lease was cancelled.', done)}
        />
      ),
    });
  }

  const partPayments = lease.partial_payment_allowed ? (
    lease.min_partial_amount !== null ? (
      <>
        Allowed, at least <Money value={lease.min_partial_amount} currency={lease.currency} /> each time
      </>
    ) : (
      'Allowed'
    )
  ) : (
    'Not allowed: each invoice is paid in full'
  );

  return (
    <PageBody>
      <PageHeader title={`Lease ${lease.reference_no}`} back={{ href: routes.leases, label: staff ? 'Leases' : 'Your lease' }} meta={<StatusBadge info={lookup(LEASE_STATUS, lease.status)} />}>
        {staff ? <Link href={routes.tenant(lease.tenant_id)}>{lease.tenant_name}</Link> : lease.tenant_name}
        {' · '}
        {staff ? <Link href={routes.property(lease.property_id)}>{lease.unit_label}</Link> : lease.unit_label}
      </PageHeader>
      <LiveMessage message={message} />

      <div className="split">
        {staff || actions.length > 0 ? (
          <div className="split-side">
            <ActionPanel actions={actions} empty="Nothing can be done to this lease in its current state." />
          </div>
        ) : null}
        <div className="stack-6">
          <Section
            title="Terms"
            actions={
              allowed.has('edit') && !editing ? (
                <Button size="sm" onClick={() => setEditing(true)}>
                  Edit terms
                </Button>
              ) : null
            }
          >
            {editing && allowed.has('edit') ? (
              <Card>
                <div className="stack-4">
                  <EditTermsForm
                    lease={lease}
                    onSaved={(saved) => {
                      onChange(saved);
                      setEditing(false);
                      setMessage('The terms were saved.');
                    }}
                  />
                  <div>
                    <Button variant="quiet" onClick={() => setEditing(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              </Card>
            ) : (
              <Facts
                columns={3}
                items={[
                  { label: 'Period', value: formatPeriod(lease.start_date, lease.end_date) },
                  { label: 'Monthly rent', value: <Money value={lease.rent_amount} currency={lease.currency} /> },
                  { label: 'Monthly maintenance charge', value: <Money value={lease.maintenance_charge_amount} currency={lease.currency} /> },
                  { label: 'Rent due', value: `${ordinal(lease.rent_due_day)} of each month` },
                  { label: 'Grace period', value: plural(lease.grace_days, 'day') },
                  { label: 'Late fee', value: describeLateFee(lease) },
                  { label: 'Part payments', value: partPayments },
                  { label: 'Notice period', value: plural(lease.notice_period_days, 'day') },
                ]}
              />
            )}
          </Section>

          <Section title="Deposit and balance">
            <Facts
              columns={3}
              items={[
                { label: 'Security deposit', value: <Money value={lease.security_deposit_amount} currency={lease.currency} /> },
                { label: 'Deposit received', value: <Money value={lease.deposit_received_amount} currency={lease.currency} /> },
                {
                  label: 'Credit held',
                  value: (
                    <>
                      <Money value={lease.credit_balance_amount} currency={lease.currency} />
                      {lease.credit_balance_amount > 0 ? <div className="small muted">From an overpayment. It is applied to the next invoice.</div> : null}
                    </>
                  ),
                },
              ]}
            />
          </Section>

          {lease.notice_given_on || lease.move_out_date || lease.activated_at || lease.ended_at || lease.end_reason ? (
            <Section title="Dates">
              <Facts
                columns={3}
                items={[
                  lease.activated_at ? { label: 'Activated on', value: formatInstantDate(lease.activated_at) } : null,
                  lease.notice_given_on ? { label: 'Notice given on', value: formatDate(lease.notice_given_on) } : null,
                  lease.move_out_date ? { label: 'Move-out date', value: formatDate(lease.move_out_date) } : null,
                  lease.ended_at ? { label: 'Ended on', value: formatInstantDate(lease.ended_at) } : null,
                  lease.end_reason ? { label: 'Reason', value: <span className="prose">{lease.end_reason}</span>, wide: true } : null,
                ]}
              />
            </Section>
          ) : null}

          <Section title="Rent schedule" description="One line for each rent period. An invoice is issued a few days before each due date.">
            {lease.schedule && lease.schedule.length > 0 ? (
              <DataTable caption="Rent schedule" columns={scheduleColumns(lease.currency)} rows={lease.schedule} rowKey={(item) => item.id} />
            ) : (
              <p className="muted">
                {lease.status === 'ACTIVE' || lease.status === 'NOTICE_PERIOD' ? 'No rent periods are scheduled.' : 'No rent periods are scheduled yet. The schedule is drawn up when the lease is activated.'}
              </p>
            )}
          </Section>
        </div>

      </div>
    </PageBody>
  );
}

function scheduleColumns(currency: string): Column<RentScheduleItem>[] {
  return [
    { key: 'period', header: 'Period', cell: (item) => formatPeriod(item.period_start, item.period_end) },
    { key: 'due', header: 'Due', cell: (item) => formatDate(item.due_date), nowrap: true },
    { key: 'rent', header: 'Rent', align: 'right', cell: (item) => <Money value={item.rent_amount} currency={currency} /> },
    { key: 'other', header: 'Other charges', align: 'right', cell: (item) => <Money value={item.other_charges_amount} currency={currency} />, hideOnPhone: true },
    {
      key: 'status',
      header: 'Status',
      cell: (item) => (
        <>
          <StatusBadge info={lookup(SCHEDULE_STATUS, item.status)} />
          {item.invoice_id ? (
            <div className="small no-print">
              <Link href={routes.invoice(item.invoice_id)}>View invoice</Link>
            </div>
          ) : null}
        </>
      ),
    },
  ];
}
