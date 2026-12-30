'use client';

import type { Payment, RefundRequest } from '@pm/types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError, seg } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate, formatDateTime, formatMoney } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { PAYMENT_STATUS, lookup } from '@/lib/labels';
import { useRecord } from '@/lib/query';
import { isOwnerLike, isStaff } from '@/lib/roles';
import { routes } from '@/lib/routes';
import { RENT_ROLES, hasReceipt, paymentModeText } from '@/features/rent/payments';
import { RoleGate } from '@/components/shell/AppShell';
import { ActionPanel, type PanelAction } from '@/components/ui/ActionPanel';
import { ButtonLink } from '@/components/ui/Button';
import { Facts, Money } from '@/components/ui/Facts';
import { MoneyField, TextAreaField, requiredPaise } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import { PageBody, PageHeader, Section } from '@/components/ui/Page';
import { QueryView } from '@/components/ui/States';
import { LiveMessage, Notice, StatusBadge } from '@/components/ui/Status';

export default function PaymentPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <RoleGate roles={RENT_ROLES}>
      <PaymentDetail id={id} />
    </RoleGate>
  );
}

function PaymentDetail({ id }: { id: string }) {
  const query = useRecord<Payment>(`/payments/${seg(id)}`);
  return <QueryView query={query}>{(payment) => <PaymentView payment={payment} onChange={query.setData} />}</QueryView>;
}

function PaymentView({ payment, onChange }: { payment: Payment; onChange: (payment: Payment) => void }) {
  const me = useMe();
  const staff = isStaff(me.role);
  const [message, setMessage] = useState<string | null>(null);

  const refundable = payment.amount - payment.refunded_amount;
  const canRefund = isOwnerLike(me.role) && (payment.status === 'CAPTURED' || payment.status === 'PARTIALLY_REFUNDED') && refundable > 0;

  const actions: PanelAction[] = canRefund
    ? [
        {
          key: 'refund',
          label: 'Refund',
          variant: 'danger',
          render: (done) => (
            <RefundForm
              payment={payment}
              refundable={refundable}
              onRefunded={(updated, amount) => {
                onChange(updated);
                setMessage(`A refund of ${formatMoney(amount, updated.currency)} was recorded.`);
                done();
              }}
            />
          ),
        },
      ]
    : [];

  const details = (
    <Section title="Details">
      <Facts
        columns={staff ? 3 : 2}
        items={[
          { label: 'Amount', value: <Money value={payment.amount} currency={payment.currency} /> },
          { label: 'Invoice', value: <Link href={routes.invoice(payment.invoice_id)}>{payment.invoice_no}</Link> },
          staff ? { label: 'Tenant', value: payment.tenant_name } : null,
          { label: staff ? 'Unit' : 'Home', value: payment.unit_label },
          { label: 'Paid by', value: paymentModeText(payment.mode, payment.method) },
          { label: 'Reference', value: payment.reference },
          payment.paid_on ? { label: 'Date paid', value: formatDate(payment.paid_on) } : null,
          { label: 'Received at', value: payment.captured_at ? formatDateTime(payment.captured_at) : 'Not received' },
          { label: 'Started at', value: formatDateTime(payment.created_at) },
          payment.receipt_no ? { label: 'Receipt number', value: payment.receipt_no } : null,
          payment.refunded_amount > 0 ? { label: 'Refunded', value: <Money value={payment.refunded_amount} currency={payment.currency} /> } : null,
          payment.failure_reason ? { label: 'Why it failed', value: <span className="prose">{payment.failure_reason}</span>, wide: true } : null,
        ]}
      />
    </Section>
  );

  // Gateway identifiers help staff trace a payment with the provider. Tenants do not need them.
  const gateway =
    staff && (payment.gateway || payment.gateway_order_id || payment.gateway_payment_id) ? (
      <Section title="Gateway record">
        <Facts
          columns={3}
          items={[
            { label: 'Gateway', value: payment.gateway },
            { label: 'Order id', value: payment.gateway_order_id ? <span className="mono">{payment.gateway_order_id}</span> : null },
            { label: 'Payment id', value: payment.gateway_payment_id ? <span className="mono">{payment.gateway_payment_id}</span> : null },
          ]}
        />
      </Section>
    ) : null;

  return (
    <PageBody>
      <PageHeader
        title={`Payment ${payment.payment_no}`}
        back={{ href: routes.payments, label: 'Payments' }}
        meta={<StatusBadge info={lookup(PAYMENT_STATUS, payment.status)} />}
        actions={
          hasReceipt(payment) ? (
            <ButtonLink href={routes.receipt(payment.id)} variant="primary">
              View receipt
            </ButtonLink>
          ) : null
        }
      />
      <LiveMessage message={message} />
      {payment.is_duplicate ? (
        <Notice tone="warn" role="note" title="A second payment for an invoice that was already settled">
          <p>
            {staff
              ? 'The gateway captured this payment after the invoice had been paid. Check with the tenant and refund it if it was paid twice.'
              : 'This payment arrived after the invoice had already been paid. Contact your property manager about getting it back.'}
          </p>
        </Notice>
      ) : null}

      {canRefund ? (
        <div className="split">
          <div className="split-side">
            <ActionPanel actions={actions} />
          </div>
          <div className="stack-6">
            {details}
            {gateway}
          </div>
        </div>
      ) : (
        <>
          {details}
          {gateway}
        </>
      )}
    </PageBody>
  );
}

function RefundForm({ payment, refundable, onRefunded }: { payment: Payment; refundable: number; onRefunded: (payment: Payment, amount: number) => void }) {
  const idem = useIdempotencyKey();
  const [amountText, setAmountText] = useState('');
  const [reason, setReason] = useState('');
  const most = formatMoney(refundable, payment.currency);

  const form = useSubmit(async () => {
    const body: RefundRequest = {
      amount: requiredPaise('amount', amountText, {
        min: 1,
        max: refundable,
        minMessage: 'Enter an amount greater than zero.',
        maxMessage: `No more than ${most} can be refunded on this payment.`,
      }),
      reason: reason.trim(),
    };
    try {
      const updated = await api.post<Payment>(`/payments/${seg(payment.id)}/refund`, body, { idempotencyKey: idem.keyFor(body) });
      idem.reset();
      onRefunded(updated, body.amount);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'REFUND_EXCEEDS_PAYMENT') fail({ amount: error.detail }, 'Check the amount.');
      throw error;
    }
  });

  return (
    <Form form={form}>
      <p className="muted">Sends money back to the tenant. This cannot be undone here, and the reason is kept in the audit log.</p>
      <MoneyField label="Amount to refund" name="amount" value={amountText} onChange={setAmountText} required hint={`Up to ${most} can be refunded.`} />
      <TextAreaField label="Reason for the refund" name="reason" value={reason} onChange={setReason} required minLength={3} maxLength={500} rows={3} />
      <FormActions>
        <SubmitButton variant="danger" busyLabel="Refunding…">
          Refund
        </SubmitButton>
      </FormActions>
    </Form>
  );
}
