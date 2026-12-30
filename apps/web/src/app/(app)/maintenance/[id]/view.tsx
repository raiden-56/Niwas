'use client';

import type {
  AddAttachmentRequest,
  AttachmentStage,
  CommentVisibility,
  CreateCommentRequest,
  FileRef,
  MaintenanceAction,
  MaintenanceAttachment,
  MaintenanceComment,
  MaintenanceDetail,
  Organization,
  QuotationComparison,
  Role,
  WorkOrder,
} from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import { api, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDateTime, formatMoney } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { useIdempotencyKey } from '@/lib/idempotency';
import {
  ATTACHMENT_STAGE_LABEL,
  COMMENT_VISIBILITY_LABEL,
  MAINTENANCE_CATEGORY_LABEL,
  MAINTENANCE_SOURCE_LABEL,
  PRIORITY,
  ROLE_LABEL,
  VENDOR_PAYMENT_STATUS,
  WORK_ORDER_STATUS,
  label,
  lookup,
} from '@/lib/labels';
import { useRecord, type QueryState } from '@/lib/query';
import { STAFF_ROLES, isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import {
  AssignForm,
  CloseForm,
  CompleteOnBehalfAction,
  ConfirmAction,
  EditRequestForm,
  ReasonAction,
  RequestQuotationsForm,
  StartOnBehalfAction,
  TriageForm,
  VerifyForm,
} from '@/features/maintenance/ActionForms';
import { ApproveForm, QuotationComparisonSection, QuotationRequestsTable, SubmitForApprovalForm } from '@/features/maintenance/Quotations';
import { requestStatus, slaReading, type Apply } from '@/features/maintenance/helpers';
import styles from '@/features/maintenance/maintenance.module.css';
import { AttachmentsByStage } from '@/features/shared/Attachments';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, type PanelAction } from '@/components/ui/ActionPanel';
import { Button } from '@/components/ui/Button';
import { Facts, Money, Timeline } from '@/components/ui/Facts';
import { SelectField, TextAreaField, TextField, textOrNull } from '@/components/ui/Field';
import { FileUploader } from '@/components/ui/Files';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { Card, PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { Badge, LiveMessage, StatusBadge } from '@/components/ui/Status';

const DETAIL_ROLES: Role[] = [...STAFF_ROLES, 'TENANT', 'VENDOR'];

export default function MaintenanceRequestPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={DETAIL_ROLES}>
      <RequestDetail id={id} />
    </RoleGate>
  );
}

function RequestDetail({ id }: { id: string }) {
  const query = useRecord<MaintenanceDetail>(`/maintenance/${seg(id)}`);
  return <QueryView query={query}>{(request) => <RequestView request={request} query={query} />}</QueryView>;
}

function RequestView({ request, query }: { request: MaintenanceDetail; query: QueryState<MaintenanceDetail> }) {
  const me = useMe();
  const role = me.role;
  const staff = isStaff(role);
  const tenant = role === 'TENANT';
  const now = useNow();
  const [message, setMessage] = useState<string | null>(null);

  // Every control on this screen exists only because the API listed its action.
  const allowed = new Set<MaintenanceAction>(request.allowed_actions ?? []);

  // Quotations are for staff only; a tenant or vendor never asks for them.
  const wantsQuotations = staff && (request.quotation_requests.length > 0 || allowed.has('submit_for_approval') || allowed.has('approve'));
  const comparison = useRecord<QuotationComparison>(wantsQuotations ? `/maintenance/${seg(request.id)}/quotations` : null);
  // Limits and targets that the review, assign and quotation forms quote back to the reader.
  const organization = useRecord<Organization>(staff ? '/organization' : null);
  const settings = organization.data?.settings;

  const { setData } = query;
  const reloadComparison = comparison.reload;
  const apply = useCallback<Apply>(
    (detail, text) => {
      setData(detail);
      setMessage(text);
      if (wantsQuotations) void reloadComparison();
    },
    [setData, reloadComparison, wantsQuotations],
  );

  /** The same, and then closes the form the action came from. */
  const closing =
    (done: () => void): Apply =>
    (detail, text) => {
      apply(detail, text);
      done();
    };

  const actions: PanelAction[] = [];
  if (allowed.has('triage')) {
    actions.push({ key: 'triage', label: 'Review and set priority', variant: 'primary', render: (done) => <TriageForm request={request} apply={closing(done)} settings={settings} /> });
  }
  if (allowed.has('assign')) {
    actions.push({ key: 'assign', label: 'Assign', variant: 'primary', render: (done) => <AssignForm request={request} apply={closing(done)} settings={settings} /> });
  }
  if (allowed.has('request_quotations')) {
    actions.push({ key: 'request_quotations', label: 'Request quotations', render: (done) => <RequestQuotationsForm request={request} apply={closing(done)} settings={settings} /> });
  }
  if (allowed.has('submit_for_approval')) {
    actions.push({
      key: 'submit_for_approval',
      label: 'Recommend a quotation',
      variant: 'primary',
      render: (done) => <SubmitForApprovalForm request={request} apply={closing(done)} query={comparison} />,
    });
  }
  if (allowed.has('approve')) {
    actions.push({ key: 'approve', label: 'Approve a quotation', variant: 'primary', render: (done) => <ApproveForm request={request} apply={closing(done)} query={comparison} /> });
  }
  if (allowed.has('reject')) {
    actions.push({
      key: 'reject',
      label: 'Reject the recommendation',
      render: (done) => (
        <ReasonAction
          request={request}
          apply={closing(done)}
          action="reject"
          label="Reason for rejecting"
          submitLabel="Reject"
          variant="danger"
          intro="No quotation is approved. The request goes back to waiting for quotations, and the manager sees your reason."
          done="The recommendation was rejected. The request is waiting for quotations again."
        />
      ),
    });
  }
  if (allowed.has('start')) {
    actions.push({ key: 'start', label: 'Record work started', render: (done) => <StartOnBehalfAction request={request} apply={closing(done)} /> });
  }
  if (allowed.has('complete')) {
    actions.push({ key: 'complete', label: 'Record work completed', render: (done) => <CompleteOnBehalfAction request={request} apply={closing(done)} /> });
  }
  if (allowed.has('hold')) {
    actions.push({
      key: 'hold',
      label: 'Put on hold',
      render: (done) => (
        <ReasonAction
          request={request}
          apply={closing(done)}
          action="hold"
          label="Reason for the hold"
          submitLabel="Put on hold"
          hint="For example: waiting for a part, or no access to the unit."
          done="The request is on hold."
        />
      ),
    });
  }
  if (allowed.has('resume')) {
    actions.push({
      key: 'resume',
      label: 'Resume work',
      variant: 'primary',
      render: (done) => <ConfirmAction request={request} apply={closing(done)} action="resume" message="The hold is lifted and the work continues." submitLabel="Resume work" done="Work has resumed." />,
    });
  }
  if (allowed.has('verify')) {
    actions.push({
      key: 'verify',
      label: tenant ? 'Confirm the work is done' : 'Confirm completed work',
      variant: 'primary',
      render: (done) => <VerifyForm request={request} apply={closing(done)} tenant={tenant} />,
    });
  }
  if (allowed.has('reopen')) {
    actions.push({
      key: 'reopen',
      label: tenant ? 'The work is not right' : 'Reopen for rework',
      render: (done) => (
        <ReasonAction
          request={request}
          apply={closing(done)}
          action="reopen"
          label="What is still wrong?"
          submitLabel={tenant ? 'Send back for rework' : 'Reopen'}
          intro={tenant ? 'The request goes back to work in progress and your property manager is told.' : 'The request goes back to work in progress and the work order is marked for rework.'}
          done="The request was reopened for rework."
        />
      ),
    });
  }
  if (allowed.has('close')) {
    actions.push({ key: 'close', label: 'Close with final cost', variant: 'primary', render: (done) => <CloseForm request={request} apply={closing(done)} /> });
  }
  if (allowed.has('edit')) {
    actions.push({ key: 'edit', label: 'Edit details', render: (done) => <EditRequestForm request={request} apply={closing(done)} /> });
  }
  if (allowed.has('cancel')) {
    actions.push({
      key: 'cancel',
      label: 'Cancel request',
      variant: 'danger',
      render: (done) => (
        <ReasonAction
          request={request}
          apply={closing(done)}
          action="cancel"
          label="Reason for cancelling"
          submitLabel="Cancel request"
          variant="danger"
          intro="A cancelled request cannot be brought back. Raise a new one if the problem returns."
          done="The request was cancelled."
        />
      ),
    });
  }

  const sla = slaReading(request, now);
  const showCosts = !tenant;
  const back = tenant ? { href: routes.maintenance, label: 'Requests' } : staff ? { href: routes.maintenance, label: 'Maintenance' } : { href: routes.home, label: 'Jobs' };

  // Oldest first. A tenant's wording folds several internal steps into one, so a step that reads
  // the same as the one before it, and carries no note, is not repeated.
  const history = [...request.history]
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    .map((item) => ({ ...item, text: requestStatus(item.to_status, role).label }))
    .filter((item, index, all) => index === 0 || item.reason || item.text !== all[index - 1]!.text);

  return (
    <PageBody>
      <PageHeader
        title={request.title}
        eyebrow={request.reference_no}
        back={back}
        meta={
          <span className={styles.headerMeta}>
            <StatusBadge info={requestStatus(request.status, role)} />
            {request.priority ? <StatusBadge info={lookup(PRIORITY, request.priority)} /> : null}
            {request.is_emergency ? <Badge tone="danger">Emergency</Badge> : null}
            {request.sla_breached && !tenant ? <Badge tone="danger">Past its resolve-by time</Badge> : null}
          </span>
        }
      />
      <LiveMessage message={message} />

      <div className={`${styles.layout} ${styles.withSide}`}>
        <div className={styles.side}>
          <ActionPanel
            title="What you can do"
            actions={actions}
            empty={tenant ? 'Nothing is needed from you right now. You will be told when this moves on.' : 'Nothing needs doing on this request right now.'}
          />
        </div>

        <div className={styles.main}>
          <Section title="Details">
            <Facts
              items={[
                { label: 'Where', value: request.unit_label ?? request.property_name },
                { label: 'Category', value: label(MAINTENANCE_CATEGORY_LABEL, request.category) },
                request.location_note ? { label: 'Where exactly', value: request.location_note, wide: true } : null,
                { label: 'Raised by', value: `${request.raised_by_name} (${label(MAINTENANCE_SOURCE_LABEL, request.source).toLowerCase()})` },
                { label: 'Raised on', value: formatDateTime(request.created_at) },
                !tenant && request.tenant_name
                  ? { label: 'Tenant', value: staff && request.tenant_id ? <Link href={routes.tenant(request.tenant_id)}>{request.tenant_name}</Link> : request.tenant_name }
                  : null,
                { label: tenant ? 'Property manager' : 'Handled by', value: request.assigned_manager_name ?? <span className="muted">Not assigned yet</span> },
                {
                  label: 'Vendor',
                  value: request.assigned_vendor_name ? (
                    staff && request.assigned_vendor_id ? (
                      <Link href={routes.vendor(request.assigned_vendor_id)}>{request.assigned_vendor_name}</Link>
                    ) : (
                      request.assigned_vendor_name
                    )
                  ) : (
                    <span className="muted">None yet</span>
                  ),
                },
                !tenant && sla ? { label: 'Resolve by', value: sla.breached ? <Badge tone="danger">{sla.text}</Badge> : `${formatDateTime(request.sla_resolve_due_at)} (${sla.text})` } : null,
                staff && request.requires_quotation !== null ? { label: 'Quotations', value: request.requires_quotation ? 'Needed' : 'Not needed' } : null,
                showCosts && request.estimated_cost_amount !== null ? { label: 'Estimated cost', value: <Money value={request.estimated_cost_amount} currency={request.currency} /> } : null,
                showCosts && request.approved_cost_amount !== null ? { label: 'Approved cost', value: <Money value={request.approved_cost_amount} currency={request.currency} /> } : null,
                showCosts && request.actual_cost_amount !== null ? { label: 'Actual cost', value: <Money value={request.actual_cost_amount} currency={request.currency} /> } : null,
                request.completed_at ? { label: 'Work completed', value: formatDateTime(request.completed_at) } : null,
                request.verified_at ? { label: 'Confirmed', value: formatDateTime(request.verified_at) } : null,
                request.closed_at ? { label: 'Closed', value: formatDateTime(request.closed_at) } : null,
                request.tenant_rating !== null ? { label: tenant ? 'Your rating' : 'Tenant rating', value: `${request.tenant_rating} of 5` } : null,
                request.cancel_reason ? { label: 'Reason for cancelling', value: <span className="prose">{request.cancel_reason}</span>, wide: true } : null,
              ]}
            />
            <div className={styles.description}>
              <p className={styles.descriptionLabel}>Description</p>
              <p className="prose">{request.description}</p>
            </div>
          </Section>

          {request.work_order ? <WorkOrderSummary workOrder={request.work_order} canOpen={staff || role === 'VENDOR'} /> : null}

          {staff && request.quotation_requests.length > 0 ? (
            <Section title="Quotations" description="Who was asked, and the quotations received so far, side by side.">
              <div className="stack-5">
                <QuotationRequestsTable requests={request.quotation_requests} />
                <QuotationComparisonSection query={comparison} />
              </div>
            </Section>
          ) : null}

          <Section title="Photos and documents">
            <AttachmentsByStage attachments={request.attachments} empty="No photos or documents have been added to this request." />
            {allowed.has('attach') ? (
              <AttachPanel
                requestId={request.id}
                role={role}
                onAdded={(attachment) => {
                  setData((previous) => (previous ? { ...previous, attachments: [...previous.attachments, attachment] } : previous));
                  setMessage('The file was added to the request.');
                }}
              />
            ) : null}
          </Section>

          <Section title="Comments">
            <CommentList comments={request.comments} showVisibility={!tenant} />
            {allowed.has('comment') ? (
              <div className={styles.addForm}>
                <Card title="Add a comment">
                  <CommentForm
                    requestId={request.id}
                    role={role}
                    onAdded={(comment) => {
                      setData((previous) => (previous ? { ...previous, comments: [...previous.comments, comment] } : previous));
                      setMessage('Your comment was added.');
                    }}
                  />
                </Card>
              </div>
            ) : null}
          </Section>

          <Section title="History">
            {history.length === 0 ? (
              <p className="muted">Nothing has happened on this request yet.</p>
            ) : (
              <Timeline
                entries={history.map((item, index) => ({
                  key: `${item.occurred_at}-${index}`,
                  title: item.text,
                  meta: `${item.actor_name ?? 'System'} · ${formatDateTime(item.occurred_at)}`,
                  body: item.reason ? <p className="prose">{item.reason}</p> : undefined,
                }))}
              />
            )}
          </Section>
        </div>
      </div>
    </PageBody>
  );
}

// -------------------------------------------------------------------------------------------------
// Work order
// -------------------------------------------------------------------------------------------------

function WorkOrderSummary({ workOrder, canOpen }: { workOrder: WorkOrder; canOpen: boolean }) {
  const agreed = workOrder.approved_amount + workOrder.variation_amount;
  const pendingVariations = workOrder.variations.filter((variation) => variation.status === 'REQUESTED').length;
  return (
    <Section
      title="Work order"
      actions={
        canOpen ? (
          <Link href={routes.workOrder(workOrder.id)} className="small">
            Open work order {workOrder.work_order_no}
          </Link>
        ) : null
      }
    >
      <Facts
        items={[
          { label: 'Number', value: workOrder.work_order_no },
          { label: 'Status', value: <StatusBadge info={lookup(WORK_ORDER_STATUS, workOrder.status)} /> },
          { label: 'Vendor', value: workOrder.vendor_name },
          {
            label: 'Agreed amount',
            value: (
              <>
                <Money value={agreed} currency={workOrder.currency} />
                {workOrder.variation_amount !== 0 ? <span className="small muted"> including {formatMoney(workOrder.variation_amount, workOrder.currency)} of approved variations</span> : null}
              </>
            ),
          },
          workOrder.scheduled_start_at ? { label: 'Scheduled start', value: formatDateTime(workOrder.scheduled_start_at) } : null,
          workOrder.started_at ? { label: 'Started', value: formatDateTime(workOrder.started_at) } : null,
          workOrder.completed_at ? { label: 'Completed', value: formatDateTime(workOrder.completed_at) } : null,
          { label: 'Payment to vendor', value: <StatusBadge info={lookup(VENDOR_PAYMENT_STATUS, workOrder.payment_status)} /> },
          pendingVariations > 0
            ? { label: 'Variations', value: <Badge tone="warn">{pendingVariations === 1 ? '1 variation is waiting for a decision' : `${pendingVariations} variations are waiting for a decision`}</Badge>, wide: true }
            : null,
          { label: 'Scope of work', value: <span className="prose">{workOrder.scope}</span>, wide: true },
          workOrder.completion_note ? { label: 'Vendor’s note on completion', value: <span className="prose">{workOrder.completion_note}</span>, wide: true } : null,
        ]}
      />
    </Section>
  );
}

// -------------------------------------------------------------------------------------------------
// Comments
// -------------------------------------------------------------------------------------------------

function CommentList({ comments, showVisibility }: { comments: MaintenanceComment[]; showVisibility: boolean }) {
  if (comments.length === 0) return <p className="muted">No comments yet.</p>;
  const ordered = [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return (
    <ul className={styles.comments}>
      {ordered.map((comment) => (
        <li key={comment.id} className={styles.comment}>
          <p className={styles.commentHead}>
            <span className={styles.commentAuthor}>{comment.author_name}</span>
            <span className={styles.commentMeta}>
              {comment.author_role ? `${label(ROLE_LABEL, comment.author_role)} · ` : ''}
              {formatDateTime(comment.created_at)}
            </span>
          </p>
          <p className={`prose ${styles.commentBody}`}>{comment.body}</p>
          {showVisibility && comment.visibility !== 'ALL' ? <p className={styles.commentScope}>Seen by: {label(COMMENT_VISIBILITY_LABEL, comment.visibility).toLowerCase()}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** Who a person of each role may address. Tenants and vendors have their own thread with staff, or everyone. */
function visibilityOptions(role: Role): { value: CommentVisibility; label: string }[] {
  if (role === 'TENANT') {
    return [
      { value: 'TENANT_THREAD', label: 'Only my property manager and owner' },
      { value: 'ALL', label: 'Everyone on this request, including the vendor' },
    ];
  }
  if (role === 'VENDOR') {
    return [
      { value: 'VENDOR_THREAD', label: 'Only the property manager and owner' },
      { value: 'ALL', label: 'Everyone on this request, including the tenant' },
    ];
  }
  return [
    { value: 'ALL', label: 'Everyone on this request (tenant and vendor included)' },
    { value: 'INTERNAL', label: 'Staff only' },
    { value: 'TENANT_THREAD', label: 'The tenant and staff' },
    { value: 'VENDOR_THREAD', label: 'The vendor and staff' },
    { value: 'OWNER_THREAD', label: 'The owner and manager' },
  ];
}

function CommentForm({ requestId, role, onAdded }: { requestId: string; role: Role; onAdded: (comment: MaintenanceComment) => void }) {
  const idem = useIdempotencyKey();
  const options = visibilityOptions(role);
  const [body, setBody] = useState('');
  // Nobody is addressed by default: the writer says who should read this before it is sent.
  const [visibility, setVisibility] = useState<CommentVisibility | ''>('');

  const form = useSubmit(async () => {
    if (visibility === '') fail({ visibility: 'Choose who should see this comment.' });
    const payload: CreateCommentRequest = { body: body.trim(), visibility };
    const comment = await api.post<MaintenanceComment>(`/maintenance/${seg(requestId)}/comments`, payload, { idempotencyKey: idem.keyFor(payload) });
    idem.reset();
    setBody('');
    onAdded(comment);
  });

  return (
    <Form form={form}>
      <TextAreaField label="Comment" name="body" value={body} onChange={setBody} required minLength={1} maxLength={2000} rows={3} />
      <SelectField label="Who should see it" name="visibility" value={visibility} onChange={setVisibility} options={options} required />
      <FormActions>
        <SubmitButton busyLabel="Adding…">Add comment</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Attachments
// -------------------------------------------------------------------------------------------------

function stageOptions(role: Role): { value: AttachmentStage; label: string }[] {
  const stages: AttachmentStage[] =
    role === 'TENANT' ? ['REPORTED', 'AFTER', 'OTHER'] : role === 'VENDOR' ? ['BEFORE', 'DURING', 'AFTER', 'INVOICE', 'OTHER'] : ['REPORTED', 'BEFORE', 'DURING', 'AFTER', 'INVOICE', 'OTHER'];
  return stages.map((stage) => ({ value: stage, label: label(ATTACHMENT_STAGE_LABEL, stage) }));
}

function AttachPanel({ requestId, role, onAdded }: { requestId: string; role: Role; onAdded: (attachment: MaintenanceAttachment) => void }) {
  const [open, setOpen] = useState(false);
  // A new key gives the next upload a clean form, with no file left over from the last one.
  const [round, setRound] = useState(0);

  if (!open) {
    return (
      <div className={`${styles.addForm} no-print`}>
        <Button onClick={() => setOpen(true)}>Add a photo or document</Button>
      </div>
    );
  }
  return (
    <div className={styles.addForm}>
      <Card title="Add a photo or document">
        <AttachForm
          key={round}
          requestId={requestId}
          role={role}
          onCancel={() => setOpen(false)}
          onAdded={(attachment) => {
            onAdded(attachment);
            setRound((value) => value + 1);
            setOpen(false);
          }}
        />
      </Card>
    </div>
  );
}

function AttachForm({ requestId, role, onAdded, onCancel }: { requestId: string; role: Role; onAdded: (attachment: MaintenanceAttachment) => void; onCancel: () => void }) {
  const idem = useIdempotencyKey();
  const [files, setFiles] = useState<FileRef[]>([]);
  const [stage, setStage] = useState<AttachmentStage | ''>('');
  const [caption, setCaption] = useState('');

  const form = useSubmit(async () => {
    const file = files[0];
    if (!file) fail({ file_id: 'Add a file.' });
    if (stage === '') fail({ stage: 'Choose what the file shows.' });
    const payload: AddAttachmentRequest = { file_id: file.id, stage, caption: textOrNull(caption) };
    const attachment = await api.post<MaintenanceAttachment>(`/maintenance/${seg(requestId)}/attachments`, payload, { idempotencyKey: idem.keyFor(payload) });
    idem.reset();
    onAdded(attachment);
  });

  return (
    <Form form={form}>
      <FileUploader label="File" name="file_id" purpose="MAINTENANCE" value={files} onChange={setFiles} required single />
      <SelectField label="What it shows" name="stage" value={stage} onChange={setStage} options={stageOptions(role)} required />
      <TextField label="Caption" name="caption" value={caption} onChange={setCaption} maxLength={200} autoComplete="off" />
      <FormActions>
        <SubmitButton busyLabel="Adding…">Add to request</SubmitButton>
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </FormActions>
    </Form>
  );
}
