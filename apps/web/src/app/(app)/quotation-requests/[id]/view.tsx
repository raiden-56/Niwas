'use client';

import type { Quotation, Role, VendorQuotationRequest } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { formatDateTime, timeLeft } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MAINTENANCE_CATEGORY_LABEL, PRIORITY, QUOTATION_REQUEST_STATUS_FOR_VENDOR, label, lookup } from '@/lib/labels';
import { useRecord, type QueryState } from '@/lib/query';
import { routes } from '@/lib/routes';
import { QuotationBuilder } from '@/features/quotations/QuotationBuilder';
import { QuotationSummary } from '@/features/quotations/QuotationSummary';
import styles from '@/features/quotations/Quotation.module.css';
import { isAwaitingQuotation, jobPlace } from '@/features/quotations/rows';
import { AttachmentsByStage } from '@/features/shared/Attachments';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, ConfirmForm, ReasonForm, type PanelAction } from '@/components/ui/ActionPanel';
import { ButtonLink } from '@/components/ui/Button';
import { Facts } from '@/components/ui/Facts';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { Badge, LiveMessage, Notice, StatusBadge } from '@/components/ui/Status';

const VENDOR_ONLY: Role[] = ['VENDOR'];

export default function QuotationRequestPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={VENDOR_ONLY}>
      <RequestDetail id={id} />
    </RoleGate>
  );
}

function RequestDetail({ id }: { id: string }) {
  // Reading the request tells the manager it has been opened (the API marks it as viewed).
  const query = useRecord<VendorQuotationRequest>(`/quotation-requests/${seg(id)}`);
  return <QueryView query={query}>{(request) => <RequestView request={request} query={query} />}</QueryView>;
}

/** A quotation the client is still considering, which the vendor may still revise or withdraw. */
function isLive(quotation: Quotation): boolean {
  return quotation.status === 'SUBMITTED' || quotation.status === 'RECOMMENDED';
}

function RequestView({ request, query }: { request: VendorQuotationRequest; query: QueryState<VendorQuotationRequest> }) {
  const now = useNow();
  const idem = useIdempotencyKey();
  const [message, setMessage] = useState<string | null>(null);
  // Counts revisions started on this screen, so each one opens the builder afresh from the new draft.
  const [round, setRound] = useState(0);

  const quotation = request.quotation;
  const awaiting = isAwaitingQuotation(request);
  const draft = quotation?.status === 'DRAFT' ? quotation : null;
  // The builder is open while the vendor has yet to answer, or while a revision is being written.
  const building = awaiting || (request.status === 'QUOTED' && draft !== null);
  const left = awaiting ? timeLeft(request.respond_by, now) : null;

  async function refresh(text: string) {
    await query.reload();
    setMessage(text);
  }

  const actions: PanelAction[] = [];
  if (quotation && isLive(quotation)) {
    actions.push({
      key: 'revise',
      label: 'Revise this quotation',
      render: (done) => (
        <ConfirmForm
          message="Opens a new draft with the same lines for you to change. The quotation you already sent stays in place until you submit the new one."
          submitLabel="Start a revision"
          onSubmit={async () => {
            await api.post<Quotation>(`/quotations/${seg(quotation.id)}/revise`, undefined, { idempotencyKey: idem.keyFor({ revise: quotation.id }) });
            idem.reset();
            setRound((value) => value + 1);
            await refresh('A new draft was opened. Change it below, then submit it.');
            done();
          }}
        />
      ),
    });
    actions.push({
      key: 'withdraw',
      label: 'Withdraw this quotation',
      variant: 'danger',
      render: (done) => (
        <ReasonForm
          label="Reason for withdrawing"
          submitLabel="Withdraw quotation"
          variant="danger"
          intro="Your quotation is taken out of consideration. The property manager sees your reason."
          onSubmit={async (reason) => {
            const body = { reason };
            await api.post<Quotation>(`/quotations/${seg(quotation.id)}/withdraw`, body, { idempotencyKey: idem.keyFor({ withdraw: quotation.id, ...body }) });
            idem.reset();
            await refresh('Your quotation was withdrawn.');
            done();
          }}
        />
      ),
    });
  }
  if (awaiting) {
    actions.push({
      key: 'decline',
      label: 'Decline this job',
      render: (done) => (
        <ReasonForm
          label="Reason for declining"
          submitLabel="Decline"
          intro="Tells the property manager you will not quote for this job, so they can ask someone else."
          hint="For example: outside your area, or not the kind of work you do."
          onSubmit={async (reason) => {
            const body = { reason };
            const updated = await api.post<VendorQuotationRequest>(`/quotation-requests/${seg(request.id)}/decline`, body, { idempotencyKey: idem.keyFor({ decline: request.id, ...body }) });
            idem.reset();
            query.setData(updated);
            setMessage('You declined this job.');
            done();
          }}
        />
      ),
    });
  }

  return (
    <PageBody>
      <PageHeader
        title={request.title}
        eyebrow={request.reference_no}
        back={{ href: routes.quotationRequests, label: 'Quotations' }}
        meta={<StatusBadge info={lookup(QUOTATION_REQUEST_STATUS_FOR_VENDOR, request.status)} />}
      />
      <LiveMessage message={message} />

      <div className={styles.requestColumns}>
        <div>
      <Section title="The job">
        <div className={styles.jobText}>
          <Facts
            items={[
              { label: 'Kind of work', value: label(MAINTENANCE_CATEGORY_LABEL, request.category) },
              request.priority ? { label: 'Priority', value: <StatusBadge info={lookup(PRIORITY, request.priority)} /> } : null,
              { label: 'Where', value: request.unit_label ? `${jobPlace(request)} (${request.unit_label})` : jobPlace(request), wide: true },
              {
                label: 'Reply by',
                value: (
                  <>
                    {formatDateTime(request.respond_by)}
                    {left ? <> {left.overdue ? <Badge tone="danger">{left.text}</Badge> : <span className="muted">({left.text})</span>}</> : null}
                  </>
                ),
                wide: true,
              },
            ]}
          />
          <div>
            <h3 className={styles.subhead}>What is wrong</h3>
            <p className="prose">{request.description}</p>
          </div>
          {request.scope_note ? (
            <div>
              <h3 className={styles.subhead}>Note from the property manager</h3>
              <p className="prose">{request.scope_note}</p>
            </div>
          ) : null}
          <div>
            <h3 className={styles.subhead}>Photos</h3>
            <AttachmentsByStage attachments={request.attachments} empty="No photos were sent with this job." />
          </div>
          <p className="small">
            <Link href={routes.maintenanceRequest(request.maintenance_request_id)}>Ask a question or read the comments on this job</Link>
          </p>
          <p className="small muted">The full address and a contact on site are shared once your quotation is approved and you accept the work order.</p>
        </div>
      </Section>
        </div>
        <div>
      <StatusNote request={request} />

      {quotation && !draft ? (
        <Section title={building ? 'Your earlier quotation' : 'Your quotation'}>
          <QuotationSummary quotation={quotation} />
        </Section>
      ) : null}

      {building ? (
        <Section
          title={draft && draft.revision > 1 ? `Revise your quotation (revision ${draft.revision})` : 'Your quotation'}
          description={
            draft && draft.revision > 1
              ? 'The quotation you sent before stays in place until you submit this one.'
              : 'List what the job needs, line by line. Save a draft to carry on later; nothing is sent until you submit.'
          }
        >
          <QuotationBuilder
            key={round}
            request={request}
            quotation={draft}
            onSaved={(outcome) => refresh(outcome === 'submit' ? 'Your quotation was submitted. You will be told when a decision is made.' : 'Draft saved. It has not been sent yet.')}
          />
        </Section>
      ) : null}

      {actions.length > 0 ? <ActionPanel title="Other options" actions={actions} /> : null}
        </div>
      </div>
    </PageBody>
  );
}

/** What the current state means for the vendor, in a sentence, when there is something to say. */
function StatusNote({ request }: { request: VendorQuotationRequest }) {
  const quotation = request.quotation;
  if (request.status === 'DECLINED') {
    return (
      <Notice tone="neutral" role="note" title="You declined this job">
        <p>Nothing more is needed from you here.</p>
      </Notice>
    );
  }
  if (request.status === 'EXPIRED') {
    return (
      <Notice tone="neutral" role="note" title="The time to reply has passed">
        <p>This request closed without a quotation from you.</p>
      </Notice>
    );
  }
  if (request.status === 'CANCELLED') {
    return (
      <Notice tone="neutral" role="note" title="This request was cancelled">
        <p>The property manager no longer needs a quotation for this job.</p>
      </Notice>
    );
  }
  if (quotation?.status === 'APPROVED') {
    return (
      <Notice tone="ok" role="note" title="Your quotation was approved">
        <p>A work order has been issued to you. Accept it to see the address and arrange the visit.</p>
        <p>
          <ButtonLink href={routes.workOrders} size="sm">
            Go to work orders
          </ButtonLink>
        </p>
      </Notice>
    );
  }
  if (quotation?.status === 'NOT_SELECTED' || quotation?.status === 'REJECTED') {
    return (
      <Notice tone="neutral" role="note" title="Another quotation was chosen for this job">
        <p>Thank you for quoting. Nothing more is needed from you here.</p>
      </Notice>
    );
  }
  return null;
}
