'use client';

import type {
  AssignRequest,
  CloseRequest,
  FileRef,
  MaintenanceCategory,
  MaintenanceDetail,
  OrgSettings,
  Priority,
  QuotationRequestRequest,
  TriageRequest,
  UpdateMaintenanceRequest,
  Vendor,
  VerifyRequest,
} from '@pm/types';
import { useState } from 'react';
import { api, errorMessage, seg } from '@/lib/api';
import { formatMoney, indiaLocalToIso, paiseToInput } from '@/lib/format';
import { MAINTENANCE_CATEGORY_LABEL, PRIORITY, label, optionsOf } from '@/lib/labels';
import { useList } from '@/lib/query';
import { CompleteWorkForm, StartWorkForm } from '@/features/shared/WorkEvidenceForms';
import { ConfirmForm, ReasonForm } from '@/components/ui/ActionPanel';
import type { ButtonVariant } from '@/components/ui/Button';
import { CheckboxField, MoneyField, RadioGroupField, SelectField, TextAreaField, TextField, requiredPaise, rupeesToPaise, textOrNull, useFields } from '@/components/ui/Field';
import { FileUploader } from '@/components/ui/Files';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { Notice } from '@/components/ui/Status';
import { CheckboxGroup } from './CheckboxGroup';
import { describeHours, useRequestAction, type Apply } from './helpers';

/**
 * The forms behind the action panel of a maintenance request. Which of them a person can open is
 * decided only by the request's `allowed_actions`; nothing here checks the status.
 */

interface ActionProps {
  request: MaintenanceDetail;
  apply: Apply;
}

// -------------------------------------------------------------------------------------------------
// Simple actions: a reason, a confirmation, or photo evidence
// -------------------------------------------------------------------------------------------------

export function ReasonAction({
  request,
  apply,
  action,
  label: fieldLabel,
  submitLabel,
  variant,
  intro,
  hint,
  done,
}: ActionProps & { action: string; label: string; submitLabel: string; variant?: ButtonVariant; intro?: string; hint?: string; done: string }) {
  const act = useRequestAction(request.id, apply);
  return <ReasonForm label={fieldLabel} submitLabel={submitLabel} variant={variant} intro={intro} hint={hint} onSubmit={(reason) => act(action, { reason }, done)} />;
}

export function ConfirmAction({ request, apply, action, message, submitLabel, done }: ActionProps & { action: string; message: string; submitLabel: string; done: string }) {
  const act = useRequestAction(request.id, apply);
  return <ConfirmForm message={message} submitLabel={submitLabel} onSubmit={() => act(action, undefined, done)} />;
}

export function StartOnBehalfAction({ request, apply }: ActionProps) {
  const act = useRequestAction(request.id, apply);
  return <StartWorkForm onBehalf onSubmit={(beforeFileIds) => act('start', { before_file_ids: beforeFileIds }, 'Work is recorded as started.')} />;
}

export function CompleteOnBehalfAction({ request, apply }: ActionProps) {
  const act = useRequestAction(request.id, apply);
  return (
    <CompleteWorkForm
      onBehalf
      onSubmit={(afterFileIds, completionNote) => act('complete', { after_file_ids: afterFileIds, completion_note: completionNote }, 'Work is recorded as completed. It now waits to be confirmed.')}
    />
  );
}

// -------------------------------------------------------------------------------------------------
// Edit
// -------------------------------------------------------------------------------------------------

export function EditRequestForm({ request, apply }: ActionProps) {
  const [values, set] = useFields({
    category: request.category as MaintenanceCategory | '',
    title: request.title,
    description: request.description,
    location_note: request.location_note ?? '',
  });

  const form = useSubmit(async () => {
    const body: UpdateMaintenanceRequest = {
      category: values.category as MaintenanceCategory,
      title: values.title.trim(),
      description: values.description.trim(),
      location_note: textOrNull(values.location_note),
    };
    apply(await api.put<MaintenanceDetail>(`/maintenance/${seg(request.id)}`, body, { ifMatch: request.version }), 'The request was updated.');
  });

  return (
    <Form form={form}>
      <SelectField label="Category" name="category" value={values.category} onChange={set('category')} options={optionsOf(MAINTENANCE_CATEGORY_LABEL)} required />
      <TextField label="Short title" name="title" value={values.title} onChange={set('title')} required minLength={3} maxLength={200} autoComplete="off" />
      <TextAreaField label="Description" name="description" value={values.description} onChange={set('description')} required minLength={3} maxLength={4000} rows={5} />
      <TextField label="Where exactly?" name="location_note" value={values.location_note} onChange={set('location_note')} maxLength={300} autoComplete="off" />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Save changes</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Triage
// -------------------------------------------------------------------------------------------------

const PRIORITIES: Priority[] = ['P1', 'P2', 'P3', 'P4'];

export function TriageForm({ request, apply, settings }: ActionProps & { settings: OrgSettings | undefined }) {
  const act = useRequestAction(request.id, apply);
  const [priority, setPriority] = useState<Priority | ''>(request.priority ?? '');
  const [emergency, setEmergency] = useState(request.is_emergency);
  const [estimate, setEstimate] = useState(paiseToInput(request.estimated_cost_amount));
  const [quotation, setQuotation] = useState<'yes' | 'no' | ''>(request.requires_quotation === null ? '' : request.requires_quotation ? 'yes' : 'no');

  const form = useSubmit(async () => {
    if (priority === '') fail({ priority: 'Choose a priority.' });
    const body: TriageRequest = {
      priority,
      is_emergency: emergency,
      estimated_cost_amount: rupeesToPaise('estimated_cost_amount', estimate),
    };
    if (quotation !== '') body.requires_quotation = quotation === 'yes';
    await act('triage', body, 'The request was reviewed and its priority set.');
  });

  return (
    <Form form={form}>
      <RadioGroupField
        legend="Priority"
        name="priority"
        value={priority}
        onChange={setPriority}
        required
        options={PRIORITIES.map((value) => ({
          value,
          label: PRIORITY[value].label,
          description: settings ? `Resolve within ${describeHours(settings.sla_resolve_hours[value])}.` : undefined,
        }))}
      />
      <CheckboxField
        label="This is an emergency"
        name="is_emergency"
        checked={emergency}
        onChange={setEmergency}
        hint={
          settings
            ? `For danger to people or serious damage. A vendor can then be assigned directly up to ${formatMoney(settings.emergency_spend_limit_amount, request.currency)}.`
            : 'For danger to people or serious damage to the property.'
        }
      />
      <MoneyField
        label="Estimated cost"
        name="estimated_cost_amount"
        value={estimate}
        onChange={setEstimate}
        hint={
          settings
            ? `A rough figure. Up to ${formatMoney(settings.direct_assign_limit_amount, request.currency)} a vendor can be assigned without quotations.`
            : 'A rough figure, if you have one.'
        }
      />
      <SelectField
        label="Are quotations needed?"
        name="requires_quotation"
        value={quotation}
        onChange={setQuotation}
        options={[
          { value: 'yes', label: 'Yes, ask vendors for quotations' },
          { value: 'no', label: 'No, a vendor can be assigned directly' },
        ]}
        placeholder="Decide later"
      />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Save review</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Vendors to choose from
// -------------------------------------------------------------------------------------------------

/** Active vendors, those who work in the request's category first. */
function useVendorChoices(category: MaintenanceCategory) {
  const list = useList<Vendor>('/vendors', { status: 'ACTIVE' });
  const matching = list.items.filter((vendor) => vendor.categories.includes(category));
  const others = list.items.filter((vendor) => !vendor.categories.includes(category));
  return { list, matching, others, vendors: [...matching, ...others] };
}

function vendorFacts(vendor: Vendor): string {
  const rating = vendor.rating_avg === null ? 'No ratings yet' : `Rated ${vendor.rating_avg.toFixed(1)} of 5`;
  return `${rating} · ${vendor.jobs_completed} ${vendor.jobs_completed === 1 ? 'job' : 'jobs'} done`;
}

function VendorsUnavailable({ loading, error, empty }: { loading: boolean; error: unknown; empty: boolean }) {
  if (loading) return <p className="muted">Loading vendors…</p>;
  if (error) return <p role="alert">{errorMessage(error)}</p>;
  if (empty) {
    return (
      <Notice tone="warn" role="note">
        There are no active vendors yet. Add a vendor from the Vendors screen first.
      </Notice>
    );
  }
  return null;
}

// -------------------------------------------------------------------------------------------------
// Assign
// -------------------------------------------------------------------------------------------------

export function AssignForm({ request, apply, settings }: ActionProps & { settings: OrgSettings | undefined }) {
  const act = useRequestAction(request.id, apply);
  const { list, matching, vendors } = useVendorChoices(request.category);
  const [mode, setMode] = useState<'self' | 'vendor' | ''>('');
  const [vendorId, setVendorId] = useState('');
  const [scope, setScope] = useState('');
  const [amount, setAmount] = useState(paiseToInput(request.estimated_cost_amount));

  const form = useSubmit(async () => {
    if (mode === '') fail({ assignment: 'Choose who will handle this.' });
    if (mode === 'self') {
      await act('assign', {}, 'The request is assigned to you.');
      return;
    }
    const body: AssignRequest = {
      vendor_id: vendorId,
      scope: scope.trim(),
      amount: requiredPaise('amount', amount, { min: 1, minMessage: 'Enter an amount greater than zero.' }),
    };
    await act('assign', body, 'The vendor was assigned and a work order issued.');
  });

  const limit = settings ? (request.is_emergency ? settings.emergency_spend_limit_amount : settings.direct_assign_limit_amount) : null;

  return (
    <Form form={form}>
      <RadioGroupField
        legend="Who will handle this?"
        name="assignment"
        value={mode}
        onChange={setMode}
        required
        options={[
          { value: 'self', label: 'Take it myself', description: 'You become the manager handling this request. Next you can request quotations, assign a vendor, or do the work in-house.' },
          { value: 'vendor', label: 'Assign a vendor directly', description: 'Issues a work order without quotations. Only allowed within the direct-assignment limit.' },
        ]}
      />
      {mode === 'vendor' ? (
        <>
          {settings ? (
            <Notice tone="info" role="note">
              {request.is_emergency ? (
                <p>
                  This request is an emergency, so a vendor can be assigned directly up to {formatMoney(settings.emergency_spend_limit_amount, request.currency)}. Above that, request quotations.
                </p>
              ) : (
                <p>
                  A vendor can be assigned directly up to {formatMoney(settings.direct_assign_limit_amount, request.currency)} ({formatMoney(settings.emergency_spend_limit_amount, request.currency)} for an
                  emergency). Above that, request quotations.
                </p>
              )}
            </Notice>
          ) : null}
          <VendorsUnavailable loading={list.loading} error={list.error} empty={vendors.length === 0} />
          {vendors.length > 0 ? (
            <>
              <SelectField
                label="Vendor"
                name="vendor_id"
                value={vendorId}
                onChange={setVendorId}
                required
                options={vendors.map((vendor) => ({
                  value: vendor.id,
                  label: matching.includes(vendor) ? vendor.business_name : `${vendor.business_name} (other category)`,
                }))}
                hint={matching.length === 0 ? `No active vendor lists ${label(MAINTENANCE_CATEGORY_LABEL, request.category).toLowerCase()}; all active vendors are shown.` : undefined}
              />
              <TextAreaField label="Scope of work" name="scope" value={scope} onChange={setScope} required minLength={3} maxLength={2000} rows={3} hint="What the vendor is being asked to do. It goes on the work order." />
              <MoneyField
                label="Agreed amount"
                name="amount"
                value={amount}
                onChange={setAmount}
                required
                hint={limit !== null ? `The limit for this request is ${formatMoney(limit, request.currency)}.` : undefined}
              />
            </>
          ) : null}
        </>
      ) : null}
      <FormActions>
        <SubmitButton busyLabel="Assigning…">{mode === 'vendor' ? 'Assign vendor' : 'Assign'}</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Request quotations
// -------------------------------------------------------------------------------------------------

const WAITING_ON_VENDOR = new Set(['SENT', 'VIEWED', 'QUOTED']);

export function RequestQuotationsForm({ request, apply, settings }: ActionProps & { settings: OrgSettings | undefined }) {
  const act = useRequestAction(request.id, apply);
  const { list, matching, vendors } = useVendorChoices(request.category);
  const [vendorIds, setVendorIds] = useState<string[]>([]);
  const [scopeNote, setScopeNote] = useState('');
  const [respondBy, setRespondBy] = useState('');

  // Vendors who already have a live request for this job cannot be asked a second time.
  const alreadyAsked = new Set(request.quotation_requests.filter((item) => WAITING_ON_VENDOR.has(item.status)).map((item) => item.vendor_id));

  const form = useSubmit(async () => {
    if (vendorIds.length === 0) fail({ vendor_ids: 'Choose at least one vendor.' });
    const body: QuotationRequestRequest = { vendor_ids: vendorIds, scope_note: textOrNull(scopeNote) };
    if (respondBy !== '') {
      const iso = indiaLocalToIso(respondBy);
      if (!iso) fail({ respond_by: 'Enter a date and time.' });
      if (new Date(iso).getTime() <= Date.now()) fail({ respond_by: 'Choose a time in the future.' });
      body.respond_by = iso;
    }
    await act('quotation-request', body, `Quotations were requested from ${vendorIds.length} ${vendorIds.length === 1 ? 'vendor' : 'vendors'}.`);
  });

  return (
    <Form form={form}>
      {settings ? (
        <p className="muted small">
          At least {settings.quotation_min_count} {settings.quotation_min_count === 1 ? 'quotation is' : 'quotations are'} needed before one can be sent for approval. Ask more vendors than that: some may not reply.
        </p>
      ) : null}
      <VendorsUnavailable loading={list.loading} error={list.error} empty={vendors.length === 0} />
      {vendors.length > 0 ? (
        <CheckboxGroup
          legend="Vendors to ask"
          name="vendor_ids"
          value={vendorIds}
          onChange={setVendorIds}
          hint={matching.length === 0 ? `No active vendor lists ${label(MAINTENANCE_CATEGORY_LABEL, request.category).toLowerCase()}; all active vendors are shown.` : undefined}
          options={vendors.map((vendor) => ({
            value: vendor.id,
            label: vendor.business_name,
            disabled: alreadyAsked.has(vendor.id),
            note: alreadyAsked.has(vendor.id) ? 'Already asked for this job.' : `${vendorFacts(vendor)}${matching.includes(vendor) ? '' : ' · Other category'}`,
          }))}
        />
      ) : null}
      <TextAreaField
        label="Scope note for the vendors"
        name="scope_note"
        value={scopeNote}
        onChange={setScopeNote}
        maxLength={2000}
        rows={3}
        hint="Anything they should allow for. They also see the request's description and photos."
      />
      <TextField
        label="Reply by"
        name="respond_by"
        type="datetime-local"
        value={respondBy}
        onChange={setRespondBy}
        hint="India time. Leave empty for 24 hours from now (2 hours for a P1 request)."
      />
      <FormActions>
        <SubmitButton busyLabel="Sending…" disabled={vendors.length === 0}>
          Request quotations
        </SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Verify (confirm completed work)
// -------------------------------------------------------------------------------------------------

const RATING_OPTIONS = [
  { value: '5', label: '5 – Excellent' },
  { value: '4', label: '4 – Good' },
  { value: '3', label: '3 – Acceptable' },
  { value: '2', label: '2 – Poor' },
  { value: '1', label: '1 – Very poor' },
] as const;

type RatingText = (typeof RATING_OPTIONS)[number]['value'];

export function VerifyForm({ request, apply, tenant }: ActionProps & { tenant: boolean }) {
  const act = useRequestAction(request.id, apply);
  const [rating, setRating] = useState<RatingText | ''>('');
  const [note, setNote] = useState('');

  const form = useSubmit(async () => {
    if (tenant && rating === '') fail({ rating: 'Choose a rating from 1 to 5.' });
    const body: VerifyRequest = { note: textOrNull(note) };
    if (rating !== '') body.rating = Number(rating) as 1 | 2 | 3 | 4 | 5;
    await act('verify', body, tenant ? 'Thank you. The work is confirmed as done.' : 'The work is confirmed as done.');
  });

  return (
    <Form form={form}>
      <p className="muted">
        {tenant
          ? 'Confirm only if the problem is fixed. If it is not, cancel this and choose “The work is not right” instead.'
          : 'Confirm that the work has been checked and is done. The request can then be closed with its final cost.'}
      </p>
      <RadioGroupField
        legend={tenant ? 'How was the work?' : 'Rating (optional)'}
        name="rating"
        value={rating}
        onChange={setRating}
        required={tenant}
        options={RATING_OPTIONS}
        hint={tenant ? 'Your rating is shared with your property manager.' : undefined}
      />
      <TextAreaField label="Note" name="note" value={note} onChange={setNote} maxLength={1000} rows={3} hint={tenant ? 'Anything your property manager should know.' : undefined} />
      <FormActions>
        <SubmitButton busyLabel="Confirming…">{tenant ? 'Confirm the work is done' : 'Confirm work'}</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Close
// -------------------------------------------------------------------------------------------------

export function CloseForm({ request, apply }: ActionProps) {
  const act = useRequestAction(request.id, apply);
  const [actual, setActual] = useState('');
  const [invoiceNo, setInvoiceNo] = useState(request.work_order?.vendor_invoice_no ?? '');
  const [invoiceFiles, setInvoiceFiles] = useState<FileRef[]>([]);

  const workOrder = request.work_order;
  const agreed = workOrder ? workOrder.approved_amount + workOrder.variation_amount : request.approved_cost_amount;

  const form = useSubmit(async () => {
    const body: CloseRequest = {
      actual_cost_amount: requiredPaise('actual_cost_amount', actual),
      vendor_invoice_no: textOrNull(invoiceNo),
      vendor_invoice_file_id: invoiceFiles[0]?.id ?? null,
    };
    await act('close', body, 'The request is closed and its cost recorded as an expense.');
  });

  return (
    <Form form={form}>
      <p className="muted">Closing records the final cost as an expense against the property. It cannot be reopened afterwards.</p>
      <MoneyField
        label="Actual cost"
        name="actual_cost_amount"
        value={actual}
        onChange={setActual}
        required
        hint={agreed !== null && agreed !== undefined ? `Agreed with the vendor: ${formatMoney(agreed, request.currency)}, including approved variations.` : 'What the work finally cost. Enter 0 if there was no charge.'}
      />
      <TextField label="Vendor invoice number" name="vendor_invoice_no" value={invoiceNo} onChange={setInvoiceNo} maxLength={60} autoComplete="off" />
      <FileUploader label="Vendor invoice" name="vendor_invoice_file_id" purpose="VENDOR_INVOICE" value={invoiceFiles} onChange={setInvoiceFiles} single hint="A photo or PDF of the vendor's bill." />
      <FormActions>
        <SubmitButton busyLabel="Closing…">Close request</SubmitButton>
      </FormActions>
    </Form>
  );
}
