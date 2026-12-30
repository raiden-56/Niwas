'use client';

import type { FileRef, Invoice, OfflinePaymentRequest, Payment } from '@pm/types';
import { useState } from 'react';
import { api, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatMoney, paiseToInput, todayInIndia } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { isOwnerLike, isStaff } from '@/lib/roles';
import { ActionPanel, ReasonForm, type PanelAction } from '@/components/ui/ActionPanel';
import { MoneyField, SelectField, TextField, requiredPaise, textOrNull, useFields } from '@/components/ui/Field';
import { FileUploader } from '@/components/ui/Files';
import { Form, FormActions, SubmitButton, useSubmit } from '@/components/ui/Form';

type OfflineMode = OfflinePaymentRequest['mode'];

const OFFLINE_MODES: { value: OfflineMode; label: string }[] = [
  { value: 'CASH', label: 'Cash' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CHEQUE', label: 'Cheque' },
];

const REFERENCE_HINT: Record<OfflineMode | '', string> = {
  '': 'Bank reference, cheque number or cash receipt number.',
  CASH: 'The number of the cash receipt you gave, if any.',
  BANK_TRANSFER: 'The bank reference (UTR) of the transfer.',
  CHEQUE: 'The cheque number.',
};

/**
 * What staff can do to an invoice. Invoices carry no `allowed_actions`, so the buttons follow the
 * role and the plain state of the invoice; the API has the final say and its message is shown.
 */
export function InvoiceActions({ invoice, onDone }: { invoice: Invoice; onDone: (message: string) => Promise<void> }) {
  const me = useMe();
  if (!isStaff(me.role)) return null;
  const ownerLike = isOwnerLike(me.role);
  const closed = invoice.status === 'VOID' || invoice.status === 'WRITTEN_OFF';

  const actions: PanelAction[] = [];

  if (invoice.balance_amount > 0 && !closed) {
    actions.push({
      key: 'offline',
      label: 'Record an offline payment',
      variant: 'primary',
      render: (done) => (
        <OfflinePaymentForm
          invoice={invoice}
          onRecorded={async (payment) => {
            await onDone(`Payment ${payment.payment_no} of ${formatMoney(payment.amount, payment.currency)} was recorded.`);
            done();
          }}
        />
      ),
    });
  }

  if (ownerLike && invoice.late_fee_amount > 0 && invoice.status !== 'PAID' && !closed) {
    actions.push({
      key: 'waive',
      label: 'Waive late fee',
      render: (done) => (
        <InvoiceReasonForm
          invoice={invoice}
          path="waive-late-fee"
          intro={`Removes the late fee of ${formatMoney(invoice.late_fee_amount, invoice.currency)} from this invoice. The reason is kept in the audit log.`}
          label="Reason for waiving the late fee"
          submitLabel="Waive late fee"
          onDone={async () => {
            await onDone('The late fee was waived.');
            done();
          }}
        />
      ),
    });
  }

  if (ownerLike && invoice.status !== 'PAID' && !closed) {
    actions.push({
      key: 'void',
      label: 'Void invoice',
      variant: 'danger',
      render: (done) => (
        <InvoiceReasonForm
          invoice={invoice}
          path="void"
          intro="A void invoice is no longer owed and cannot be paid. An invoice that already has payments cannot be voided. The reason is kept in the audit log."
          label="Reason for voiding"
          submitLabel="Void invoice"
          danger
          onDone={async () => {
            await onDone('The invoice was voided.');
            done();
          }}
        />
      ),
    });
  }

  return (
    <ActionPanel
      actions={actions}
      empty={closed ? 'This invoice is closed. Nothing more can be done to it.' : invoice.status === 'PAID' ? 'This invoice is paid in full.' : 'Nothing needs doing here right now.'}
    />
  );
}

/** Waive late fee and void: both take a written reason and answer with the invoice. */
function InvoiceReasonForm({
  invoice,
  path,
  intro,
  label,
  submitLabel,
  danger,
  onDone,
}: {
  invoice: Invoice;
  path: 'waive-late-fee' | 'void';
  intro: string;
  label: string;
  submitLabel: string;
  danger?: boolean;
  onDone: () => Promise<void>;
}) {
  const idem = useIdempotencyKey();
  return (
    <ReasonForm
      intro={intro}
      label={label}
      hint="At least a few words."
      submitLabel={submitLabel}
      variant={danger ? 'danger' : 'primary'}
      onSubmit={async (reason) => {
        const body = { reason };
        await api.post<Invoice>(`/invoices/${seg(invoice.id)}/${path}`, body, { idempotencyKey: idem.keyFor(body) });
        idem.reset();
        await onDone();
      }}
    />
  );
}

/** Cash, bank transfer or cheque received outside the app, with optional proof. */
function OfflinePaymentForm({ invoice, onRecorded }: { invoice: Invoice; onRecorded: (payment: Payment) => Promise<void> }) {
  const idem = useIdempotencyKey();
  const today = todayInIndia();
  const [values, set] = useFields({
    amount: paiseToInput(invoice.balance_amount),
    mode: '' as OfflineMode | '',
    reference: '',
    paid_on: today,
  });
  const [proof, setProof] = useState<FileRef[]>([]);

  const form = useSubmit(async () => {
    const body: OfflinePaymentRequest = {
      invoice_id: invoice.id,
      amount: requiredPaise('amount', values.amount, { min: 1, minMessage: 'Enter an amount greater than zero.' }),
      mode: values.mode as OfflineMode,
      reference: textOrNull(values.reference),
      paid_on: values.paid_on,
      proof_file_id: proof[0]?.id ?? null,
    };
    const payment = await api.post<Payment>('/payments/offline', body, { idempotencyKey: idem.keyFor(body) });
    idem.reset();
    await onRecorded(payment);
  });

  return (
    <Form form={form}>
      <MoneyField
        label="Amount received"
        name="amount"
        value={values.amount}
        onChange={set('amount')}
        required
        hint={`The balance is ${formatMoney(invoice.balance_amount, invoice.currency)}. Anything above it is kept as credit on the lease and applied to the next invoice.`}
      />
      <SelectField label="Received by" name="mode" value={values.mode} onChange={set('mode')} options={OFFLINE_MODES} required />
      <TextField label="Reference" name="reference" value={values.reference} onChange={set('reference')} maxLength={80} autoComplete="off" hint={REFERENCE_HINT[values.mode]} />
      <TextField label="Date received" name="paid_on" type="date" value={values.paid_on} onChange={set('paid_on')} required max={today} />
      <FileUploader
        label="Proof of payment"
        name="proof_file_id"
        purpose="PAYMENT_PROOF"
        value={proof}
        onChange={setProof}
        single
        hint="A photo of the cheque or receipt, or the bank's confirmation."
      />
      <FormActions>
        <SubmitButton busyLabel="Recording…">Record payment</SubmitButton>
      </FormActions>
    </Form>
  );
}
