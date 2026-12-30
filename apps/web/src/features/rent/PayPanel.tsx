'use client';

import type { CreatePaymentRequest, CreatePaymentResponse, Invoice } from '@pm/types';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { goToCheckout } from '@/lib/files';
import { formatDate, formatMoney, paiseToInput, parseRupees } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { MoneyField, requiredPaise } from '@/components/ui/Field';
import { Form, FormActions, SubmitButton, fail, useSubmit } from '@/components/ui/Form';
import styles from './rent.module.css';

/** The invoice statuses a tenant can pay against. */
export function isPayable(invoice: Invoice): boolean {
  return invoice.balance_amount > 0 && (invoice.status === 'ISSUED' || invoice.status === 'PARTIALLY_PAID' || invoice.status === 'OVERDUE');
}

/**
 * The tenant's "pay rent" panel.
 *
 * The full balance is paid unless the lease allows part payments, in which case an amount field
 * appears. Submitting creates the payment (with an Idempotency-Key made when this panel opened,
 * so a second click or a retry cannot create a second payment) and sends the browser to the
 * gateway's checkout page. The gateway brings the tenant back to /payments/return.
 */
export function PayPanel({
  invoice,
  onStale,
  onRestored,
}: {
  invoice: Invoice;
  /** The invoice on screen is out of date (already paid, or the balance changed): reload it and show this message. */
  onStale: (message: string, tone: 'ok' | 'warn') => void;
  /** The page was restored by the browser's Back button, possibly after a payment: reload the invoice. */
  onRestored: () => void;
}) {
  const idem = useIdempotencyKey();
  const balance = invoice.balance_amount;
  const partial = invoice.partial_payment_allowed;
  // The smallest part payment, never more than what is left to pay.
  const minimum = Math.min(invoice.min_partial_amount ?? 1, balance);
  const [amountText, setAmountText] = useState(() => paiseToInput(balance));
  const [leaving, setLeaving] = useState(false);

  // Coming back with the browser's Back button can restore this page from memory: make it usable again.
  const restoredRef = useRef(onRestored);
  restoredRef.current = onRestored;
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setLeaving(false);
      restoredRef.current();
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const form = useSubmit(async () => {
    const amount = partial
      ? requiredPaise('amount', amountText, {
          min: minimum,
          max: balance,
          minMessage: `The smallest part payment for this lease is ${formatMoney(minimum, invoice.currency)}.`,
          maxMessage: `This is more than the balance of ${formatMoney(balance, invoice.currency)}.`,
        })
      : balance;
    const body: CreatePaymentRequest = { invoice_id: invoice.id, amount };

    let result: CreatePaymentResponse;
    try {
      result = await api.post<CreatePaymentResponse>('/payments/create', body, { idempotencyKey: idem.keyFor(body) });
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'INVOICE_ALREADY_PAID') {
          onStale('This invoice is already paid. Nothing more was charged.', 'ok');
          return;
        }
        if (error.code === 'AMOUNT_NOT_ALLOWED') {
          if (partial) fail({ amount: error.detail }, 'Check the amount.');
          // The balance on screen is out of date: fetch it again so the next attempt uses the right figure.
          onStale(error.detail, 'warn');
          return;
        }
        if (error.code === 'GATEWAY_UNAVAILABLE') {
          fail({}, `${error.detail} No money was taken. Try again in a few minutes.`);
        }
      }
      throw error;
    }

    // This request is done. Paying again later (for example after pressing Back) is a new one.
    idem.reset();
    setLeaving(true);
    try {
      goToCheckout(result.checkout.checkout_url);
    } catch (error) {
      setLeaving(false);
      throw error;
    }
  });

  const typed = partial ? parseRupees(amountText) : balance;
  const shown = typed !== null && typed >= minimum && typed <= balance ? typed : balance;
  const overdue = invoice.status === 'OVERDUE';

  return (
    <section className={`${styles.pay} no-print`} aria-labelledby="pay-heading">
      <div className={styles.payBody}>
      <div>
        <h2 id="pay-heading" className={styles.payLabel}>
          {invoice.amount_paid > 0 ? 'Balance to pay' : 'Amount to pay'}
        </h2>
        <span className={`${styles.payAmount} num`}>{formatMoney(balance, invoice.currency)}</span>
        <p className={overdue ? styles.payOverdue : styles.payDue}>{overdue ? `Overdue. It was due on ${formatDate(invoice.due_date)}.` : `Due on ${formatDate(invoice.due_date)}.`}</p>
      </div>
      <Form form={form}>
        {partial ? (
          <MoneyField
            label="Amount to pay now"
            name="amount"
            value={amountText}
            onChange={setAmountText}
            required
            hint={
              minimum < balance
                ? `Your lease allows part payments. Pay the full balance, or any amount from ${formatMoney(minimum, invoice.currency)} up to ${formatMoney(balance, invoice.currency)}.`
                : 'Pay the full balance.'
            }
          />
        ) : null}
        <FormActions>
          <SubmitButton block busyLabel="Starting payment…" disabled={leaving}>
            {leaving ? 'Opening the payment page…' : `Pay ${formatMoney(shown, invoice.currency)}`}
          </SubmitButton>
        </FormActions>
        <p className={styles.payNote}>You will be taken to the payment page and brought back here afterwards. The invoice updates once the payment is confirmed.</p>
      </Form>
      </div>
    </section>
  );
}
