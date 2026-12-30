'use client';

import type { Role, WorkOrder, WorkOrderAction } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney, timeLeft } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { MAINTENANCE_CATEGORY_LABEL, PRIORITY, VARIATION_STATUS, VENDOR_PAYMENT_STATUS, WORK_ORDER_STATUS, label, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { STAFF_ROLES, isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { AttachmentsByStage } from '@/features/shared/Attachments';
import {
  AcceptForm,
  CompleteForm,
  DeclineForm,
  RecordPaymentForm,
  ScheduleForm,
  StartForm,
  VariationDecisionForm,
  VariationRequestForm,
} from '@/features/work-orders/ActionForms';
import { agreedAmount, balanceDue, type ApplyWorkOrder } from '@/features/work-orders/helpers';
import styles from '@/features/work-orders/work-orders.module.css';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, type PanelAction } from '@/components/ui/ActionPanel';
import { Facts } from '@/components/ui/Facts';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { Badge, LiveMessage, StatusBadge } from '@/components/ui/Status';

const WORK_ORDER_ROLES: Role[] = [...STAFF_ROLES, 'VENDOR'];

export default function WorkOrderPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={WORK_ORDER_ROLES}>
      <WorkOrderDetail id={id} />
    </RoleGate>
  );
}

function WorkOrderDetail({ id }: { id: string }) {
  const query = useRecord<WorkOrder>(`/work-orders/${seg(id)}`);
  return <QueryView query={query}>{(workOrder) => <WorkOrderView workOrder={workOrder} onChange={query.setData} />}</QueryView>;
}

function WorkOrderView({ workOrder, onChange }: { workOrder: WorkOrder; onChange: (workOrder: WorkOrder) => void }) {
  const me = useMe();
  const staff = isStaff(me.role);
  const vendor = me.role === 'VENDOR';
  const now = useNow();
  const [message, setMessage] = useState<string | null>(null);

  // Every button on this screen exists only because the API listed its action.
  const allowed = new Set<WorkOrderAction>(workOrder.allowed_actions ?? []);

  const apply = useCallback<ApplyWorkOrder>(
    (updated, text) => {
      onChange(updated);
      setMessage(text);
    },
    [onChange],
  );
  /** The same, and then closes the form the action came from. */
  const closing =
    (done: () => void): ApplyWorkOrder =>
    (updated, text) => {
      apply(updated, text);
      done();
    };

  const actions: PanelAction[] = [];
  if (allowed.has('accept')) {
    actions.push({ key: 'accept', label: 'Accept', variant: 'primary', render: (done) => <AcceptForm workOrder={workOrder} apply={closing(done)} /> });
  }
  if (allowed.has('schedule')) {
    actions.push({
      key: 'schedule',
      label: workOrder.scheduled_start_at ? 'Change the scheduled time' : 'Schedule the visit',
      variant: workOrder.scheduled_start_at ? 'secondary' : 'primary',
      render: (done) => <ScheduleForm workOrder={workOrder} apply={closing(done)} />,
    });
  }
  if (allowed.has('start')) {
    actions.push({ key: 'start', label: 'Start work', variant: 'primary', render: (done) => <StartForm workOrder={workOrder} apply={closing(done)} /> });
  }
  if (allowed.has('complete')) {
    actions.push({ key: 'complete', label: 'Mark as completed', variant: 'primary', render: (done) => <CompleteForm workOrder={workOrder} apply={closing(done)} /> });
  }
  if (allowed.has('request_variation')) {
    actions.push({ key: 'request_variation', label: 'Ask for extra cost', render: (done) => <VariationRequestForm workOrder={workOrder} apply={closing(done)} /> });
  }
  if (allowed.has('decide_variation')) {
    for (const variation of workOrder.variations) {
      if (variation.status !== 'REQUESTED') continue;
      actions.push({
        key: `decide_variation-${variation.id}`,
        label: `Decide on the variation of ${formatMoney(variation.amount, workOrder.currency)}`,
        variant: 'primary',
        render: (done) => <VariationDecisionForm workOrder={workOrder} variation={variation} apply={closing(done)} />,
      });
    }
  }
  if (allowed.has('record_payment')) {
    actions.push({ key: 'record_payment', label: 'Record a payment to the vendor', render: (done) => <RecordPaymentForm workOrder={workOrder} apply={closing(done)} /> });
  }
  if (allowed.has('decline')) {
    actions.push({ key: 'decline', label: 'Decline', variant: 'danger', render: (done) => <DeclineForm workOrder={workOrder} apply={closing(done)} /> });
  }

  const respondLeft = workOrder.status === 'ISSUED' ? timeLeft(workOrder.respond_by, now) : null;
  const pendingVariations = workOrder.variations.filter((variation) => variation.status === 'REQUESTED').length;
  const due = balanceDue(workOrder);

  return (
    <PageBody>
      <PageHeader
        title={workOrder.title}
        eyebrow={`Work order ${workOrder.work_order_no}`}
        back={{ href: routes.workOrders, label: 'Work orders' }}
        meta={
          <span className={styles.headerMeta}>
            <StatusBadge info={lookup(WORK_ORDER_STATUS, workOrder.status)} />
            {workOrder.priority ? <StatusBadge info={lookup(PRIORITY, workOrder.priority)} /> : null}
            {pendingVariations > 0 ? <Badge tone="warn">Variation waiting for a decision</Badge> : null}
          </span>
        }
      />
      <LiveMessage message={message} />

      <div className={styles.layout}>
        <div className={styles.side}>
          <ActionPanel
            title="What you can do"
            actions={actions}
            empty={vendor ? 'Nothing is needed from you on this job right now.' : 'Nothing needs doing on this work order right now. The vendor’s steps are theirs to take.'}
          />
        </div>

        <div className={styles.main}>
          <Section title="The job">
            <Facts
              items={[
                {
                  label: 'Maintenance request',
                  value: <Link href={routes.maintenanceRequest(workOrder.maintenance_request_id)}>{workOrder.reference_no}</Link>,
                },
                { label: 'Kind of work', value: label(MAINTENANCE_CATEGORY_LABEL, workOrder.category) },
                { label: 'Where', value: workOrder.unit_label ?? workOrder.property_name },
                { label: 'Vendor', value: staff ? <Link href={routes.vendor(workOrder.vendor_id)}>{workOrder.vendor_name}</Link> : workOrder.vendor_name },
                {
                  label: 'Address',
                  value: workOrder.address ?? <span className="muted">{vendor ? 'Shown once you accept the work order' : 'Not recorded'}</span>,
                  wide: true,
                },
                {
                  label: 'Contact on site',
                  value:
                    workOrder.site_contact_name || workOrder.site_contact_phone ? (
                      [workOrder.site_contact_name, workOrder.site_contact_phone].filter(Boolean).join(', ')
                    ) : (
                      <span className="muted">{vendor ? 'Shown once you accept the work order' : 'None recorded'}</span>
                    ),
                  wide: true,
                },
                { label: 'Scope of work', value: <span className="prose">{workOrder.scope}</span>, wide: true },
              ]}
            />
          </Section>

          <Section title="Progress">
            <Facts
              items={[
                { label: 'Issued', value: formatDateTime(workOrder.created_at) },
                respondLeft
                  ? {
                      label: 'Reply by',
                      value: (
                        <>
                          {formatDateTime(workOrder.respond_by)} {respondLeft.overdue ? <Badge tone="danger">{respondLeft.text}</Badge> : <span className="muted">({respondLeft.text})</span>}
                        </>
                      ),
                    }
                  : null,
                { label: 'Scheduled start', value: workOrder.scheduled_start_at ? formatDateTime(workOrder.scheduled_start_at) : <span className="muted">Not scheduled</span> },
                workOrder.started_at ? { label: 'Started', value: formatDateTime(workOrder.started_at) } : null,
                workOrder.completed_at ? { label: 'Completed', value: formatDateTime(workOrder.completed_at) } : null,
                workOrder.verified_at ? { label: 'Confirmed', value: formatDateTime(workOrder.verified_at) } : null,
                workOrder.closed_at ? { label: 'Closed', value: formatDateTime(workOrder.closed_at) } : null,
                workOrder.warranty_until ? { label: 'Warranty until', value: formatDate(workOrder.warranty_until) } : null,
                workOrder.completion_note ? { label: 'What was done', value: <span className="prose">{workOrder.completion_note}</span>, wide: true } : null,
              ]}
            />
          </Section>

          <Section title="Amounts">
            <dl className={styles.ledger}>
              <LedgerRow label="Approved amount" value={formatMoney(workOrder.approved_amount, workOrder.currency)} />
              <LedgerRow label="Approved variations" value={formatMoney(workOrder.variation_amount, workOrder.currency)} />
              <LedgerRow label="Agreed in all" value={formatMoney(agreedAmount(workOrder), workOrder.currency)} />
              {workOrder.actual_amount !== null ? <LedgerRow label="Final cost" value={formatMoney(workOrder.actual_amount, workOrder.currency)} /> : null}
              <LedgerRow label="Paid so far" value={formatMoney(workOrder.paid_amount, workOrder.currency)} />
              <div className={`${styles.ledgerRow} ${styles.ledgerTotal}`}>
                <dt>Still to pay</dt>
                <dd>{formatMoney(due, workOrder.currency)}</dd>
              </div>
            </dl>
            <p className={styles.ledgerNote}>
              <StatusBadge info={lookup(VENDOR_PAYMENT_STATUS, workOrder.payment_status)} />
              {workOrder.vendor_invoice_no ? <span className="small muted"> Vendor invoice {workOrder.vendor_invoice_no}</span> : null}
            </p>
          </Section>

          <Section title="Variations" description="Extra cost the vendor has asked for on top of the approved amount.">
            {workOrder.variations.length === 0 ? (
              <p className="muted">{vendor ? 'You have not asked for any extra cost on this job.' : 'The vendor has not asked for any extra cost.'}</p>
            ) : (
              <ul className={styles.variations}>
                {workOrder.variations.map((variation) => (
                  <li key={variation.id} className={styles.variation}>
                    <p className={styles.variationHead}>
                      <span className={styles.variationAmount}>{formatMoney(variation.amount, workOrder.currency)}</span>
                      <StatusBadge info={lookup(VARIATION_STATUS, variation.status)} />
                    </p>
                    <p className={`prose ${styles.variationText}`}>{variation.reason}</p>
                    {variation.decision_note ? (
                      <p className={styles.variationText}>
                        <span className="strong">Note with the decision: </span>
                        <span className="prose">{variation.decision_note}</span>
                      </p>
                    ) : null}
                    <p className={styles.variationMeta}>Asked for on {formatDateTime(variation.created_at)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Photos and documents">
            <AttachmentsByStage attachments={workOrder.attachments} empty="No photos yet. Photos are added when work starts and when it is completed." />
          </Section>
        </div>
      </div>
    </PageBody>
  );
}

function LedgerRow({ label: term, value }: { label: string; value: string }) {
  return (
    <div className={styles.ledgerRow}>
      <dt>{term}</dt>
      <dd>{value}</dd>
    </div>
  );
}
