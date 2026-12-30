'use client';

import type {
  AcceptWorkOrderRequest,
  RecordVendorPaymentRequest,
  ScheduleWorkOrderRequest,
  VariationDecisionRequest,
  VariationRequest,
  WorkOrder,
  WorkOrderVariation,
} from '@pm/types';
import { useState } from 'react';
import { seg } from '@/lib/api';
import { formatMoney, indiaLocalToIso, isoToIndiaLocal, paiseToInput } from '@/lib/format';
import { CompleteWorkForm, StartWorkForm } from '@/features/shared/WorkEvidenceForms';
import { ReasonForm } from '@/components/ui/ActionPanel';
import { MoneyField, RadioGroupField, SelectField, TextAreaField, TextField, requiredPaise, textOrNull } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { agreedAmount, balanceDue, useWorkOrderAction, type ApplyWorkOrder } from './helpers';

/**
 * The forms behind the action panel of a work order. Which of them a person can open is decided
 * only by the work order's `allowed_actions`; nothing here checks the status.
 */

interface ActionProps {
  workOrder: WorkOrder;
  apply: ApplyWorkOrder;
}

/** Reads a `datetime-local` field as India time. An empty optional field gives undefined. */
function readStart(name: string, value: string, required: boolean): string | undefined {
  if (value === '') {
    if (required) fail({ [name]: 'Enter a date and time.' });
    return undefined;
  }
  const iso = indiaLocalToIso(value);
  if (!iso) fail({ [name]: 'Enter a date and time.' });
  if (new Date(iso).getTime() <= Date.now()) fail({ [name]: 'Choose a time in the future.' });
  return iso;
}

// -------------------------------------------------------------------------------------------------
// Vendor: accept, decline, schedule, start, complete, ask for a variation
// -------------------------------------------------------------------------------------------------

export function AcceptForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  const [start, setStart] = useState('');

  const form = useSubmit(async () => {
    const body: AcceptWorkOrderRequest = {};
    const iso = readStart('scheduled_start_at', start, false);
    if (iso) body.scheduled_start_at = iso;
    await act('accept', body, iso ? 'You accepted the work order and scheduled the visit.' : 'You accepted the work order. Schedule the visit when you know the time.');
  });

  return (
    <Form form={form}>
      <p className="muted">
        You agree to do the work described for {formatMoney(agreedAmount(workOrder), workOrder.currency)}. The full address and a contact on site are shown once you accept.
      </p>
      <TextField
        label="When will you start?"
        name="scheduled_start_at"
        type="datetime-local"
        value={start}
        onChange={setStart}
        hint="India time. Leave empty if you have not agreed a time yet; you can schedule it afterwards."
      />
      <FormActions>
        <SubmitButton busyLabel="Accepting…">Accept work order</SubmitButton>
      </FormActions>
    </Form>
  );
}

export function DeclineForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  return (
    <ReasonForm
      label="Reason for declining"
      submitLabel="Decline work order"
      variant="danger"
      intro="The job goes back to the property manager, who will choose another vendor. This cannot be undone."
      onSubmit={(reason) => act('decline', { reason }, 'You declined the work order.')}
    />
  );
}

export function ScheduleForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  const [start, setStart] = useState(isoToIndiaLocal(workOrder.scheduled_start_at));

  const form = useSubmit(async () => {
    const body: ScheduleWorkOrderRequest = { scheduled_start_at: readStart('scheduled_start_at', start, true) as string };
    await act('schedule', body, 'The visit was scheduled. The property manager and the tenant are told.');
  });

  return (
    <Form form={form}>
      <TextField
        label="When will you start?"
        name="scheduled_start_at"
        type="datetime-local"
        value={start}
        onChange={setStart}
        required
        hint={workOrder.site_contact_name ? `India time. Agree the time with ${workOrder.site_contact_name} first.` : 'India time. Agree the time with the contact on site first.'}
      />
      <FormActions>
        <SubmitButton busyLabel="Saving…">{workOrder.scheduled_start_at ? 'Change the time' : 'Schedule visit'}</SubmitButton>
      </FormActions>
    </Form>
  );
}

export function StartForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  return <StartWorkForm onSubmit={(beforeFileIds) => act('start', { before_file_ids: beforeFileIds }, 'Work has started.')} />;
}

export function CompleteForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  return (
    <CompleteWorkForm
      onSubmit={(afterFileIds, completionNote) =>
        act('complete', { after_file_ids: afterFileIds, completion_note: completionNote }, 'The work is marked as completed. It now waits to be confirmed by the tenant or the property manager.')
      }
    />
  );
}

export function VariationRequestForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');

  const form = useSubmit(async () => {
    const body: VariationRequest = {
      amount: requiredPaise('amount', amount, { min: 1, minMessage: 'Enter an amount greater than zero.' }),
      reason: reason.trim(),
    };
    await act('variations', body, 'Your request for extra cost was sent for a decision.');
  });

  return (
    <Form form={form}>
      <p className="muted">
        Use this when the job needs more than was agreed, for example a part that turned out to be damaged. Do not do the extra work until it is approved: the agreed amount stays at{' '}
        {formatMoney(agreedAmount(workOrder), workOrder.currency)} until then.
      </p>
      <MoneyField label="Extra amount" name="amount" value={amount} onChange={setAmount} required hint="On top of what is already agreed, tax included." />
      <TextAreaField label="Why is it needed?" name="reason" value={reason} onChange={setReason} required minLength={3} maxLength={1000} rows={3} />
      <FormActions>
        <SubmitButton busyLabel="Sending…">Ask for approval</SubmitButton>
      </FormActions>
    </Form>
  );
}

// -------------------------------------------------------------------------------------------------
// Staff: decide a variation, record a payment to the vendor
// -------------------------------------------------------------------------------------------------

export function VariationDecisionForm({ workOrder, variation, apply }: ActionProps & { variation: WorkOrderVariation }) {
  const act = useWorkOrderAction(workOrder.id, apply);
  // Nothing is chosen for the reader.
  const [decision, setDecision] = useState<'approve' | 'reject' | ''>('');
  const [note, setNote] = useState('');
  const amount = formatMoney(variation.amount, workOrder.currency);

  const form = useSubmit(async () => {
    if (decision === '') fail({ decision: 'Choose approve or reject.' });
    if (decision === 'reject' && note.trim() === '') fail({ note: 'Say why, so the vendor knows what to do next.' });
    const body: VariationDecisionRequest = { note: textOrNull(note) };
    await act(
      `variations/${seg(variation.id)}/${decision}`,
      body,
      decision === 'approve' ? `The variation of ${amount} was approved and added to the agreed amount.` : `The variation of ${amount} was rejected.`,
    );
  });

  return (
    <Form form={form}>
      <p>
        {workOrder.vendor_name} asks for {amount} more than the {formatMoney(agreedAmount(workOrder), workOrder.currency)} agreed.
      </p>
      <p className="prose muted">{variation.reason}</p>
      <RadioGroupField
        legend="Decision"
        name="decision"
        value={decision}
        onChange={setDecision}
        required
        options={[
          { value: 'approve', label: 'Approve', description: `The agreed amount becomes ${formatMoney(agreedAmount(workOrder) + variation.amount, workOrder.currency)}.` },
          { value: 'reject', label: 'Reject', description: 'The agreed amount stays as it is.' },
        ]}
      />
      <TextAreaField
        label="Note for the vendor"
        name="note"
        value={note}
        onChange={setNote}
        maxLength={1000}
        rows={3}
        hideOptional
        hint={decision === 'reject' ? 'Required when you reject.' : 'Required when you reject; otherwise optional.'}
      />
      <FormActions>
        <SubmitButton busyLabel="Saving…">Record decision</SubmitButton>
      </FormActions>
    </Form>
  );
}

const PAYMENT_MODES: { value: RecordVendorPaymentRequest['mode']; label: string }[] = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'UPI', label: 'UPI' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CASH', label: 'Cash' },
];

export function RecordPaymentForm({ workOrder, apply }: ActionProps) {
  const act = useWorkOrderAction(workOrder.id, apply);
  const due = balanceDue(workOrder);
  const [amount, setAmount] = useState(due > 0 ? paiseToInput(due) : '');
  const [mode, setMode] = useState<RecordVendorPaymentRequest['mode'] | ''>('');
  const [reference, setReference] = useState('');

  const form = useSubmit(async () => {
    if (mode === '') fail({ mode: 'Choose how it was paid.' });
    const body: RecordVendorPaymentRequest = {
      amount: requiredPaise('amount', amount, { min: 1, minMessage: 'Enter an amount greater than zero.' }),
      mode,
      reference: textOrNull(reference),
    };
    await act('record-payment', body, `A payment of ${formatMoney(body.amount, workOrder.currency)} to ${workOrder.vendor_name} was recorded.`);
  });

  return (
    <Form form={form}>
      <p className="muted">Records money already paid to the vendor outside this system. It does not move any money.</p>
      <MoneyField
        label="Amount paid"
        name="amount"
        value={amount}
        onChange={setAmount}
        required
        hint={`Still to pay: ${formatMoney(due, workOrder.currency)}. Paid so far: ${formatMoney(workOrder.paid_amount, workOrder.currency)}.`}
      />
      <SelectField label="Paid by" name="mode" value={mode} onChange={setMode} options={PAYMENT_MODES} required />
      <TextField label="Reference" name="reference" value={reference} onChange={setReference} maxLength={80} autoComplete="off" hint="A transaction, UTR or cheque number, if there is one." />
      <FormActions>
        <SubmitButton busyLabel="Recording…">Record payment</SubmitButton>
      </FormActions>
    </Form>
  );
}
