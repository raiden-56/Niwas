'use client';

import type { Payment } from '@pm/types';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { api, errorMessage, isAbort } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatMoney } from '@/lib/format';
import { isStaff } from '@/lib/roles';
import { isUuid, routes } from '@/lib/routes';
import { hasReceipt } from '@/features/rent/payments';
import { Button, ButtonLink } from '@/components/ui/Button';
import { PageBody, PageHeader } from '@/components/ui/Page';
import { EmptyState, Loading } from '@/components/ui/States';
import { Notice } from '@/components/ui/Status';
import styles from './return.module.css';

/**
 * Where the payment gateway sends the browser back to: /payments/return?payment_id=<id>.
 *
 * The page has loaded from scratch, so the app shell has already restored the session from the
 * refresh cookie before any of this renders. The payment is then checked every two seconds for
 * about half a minute, until the gateway's confirmation has reached the API.
 */
export default function PaymentReturnPage() {
  return (
    <PageBody>
      <PageHeader title="Payment" />
      <Suspense fallback={<Loading label="Checking your payment…" />}>
        <PaymentReturn />
      </Suspense>
    </PageBody>
  );
}

const POLL_MS = 2000;
const MAX_ATTEMPTS = 15;

type Outcome =
  | { kind: 'checking'; payment: Payment | null }
  | { kind: 'settled'; payment: Payment }
  | { kind: 'waiting'; payment: Payment | null }
  | { kind: 'error'; message: string };

/** The statuses at which there is nothing more to wait for. */
function isSettled(payment: Payment): boolean {
  return payment.status !== 'CREATED' && payment.status !== 'PENDING' && payment.status !== 'AUTHORIZED';
}

function PaymentReturn() {
  const me = useMe();
  const paymentId = useSearchParams().get('payment_id');
  const valid = isUuid(paymentId);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'checking', payment: null });
  // Bumped by "Check again" to start a fresh round of checks.
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!valid || !paymentId) return;
    let stopped = false;
    let timer: number | undefined;
    let attempts = 0;
    const controller = new AbortController();
    setOutcome((previous) => ({ kind: 'checking', payment: previous.kind === 'error' ? null : previous.payment }));

    // One request at a time: the next check is only scheduled once the previous one has answered.
    const check = async () => {
      attempts += 1;
      try {
        const payment = await api.post<Payment>('/payments/verify', { payment_id: paymentId }, { signal: controller.signal });
        if (stopped) return;
        if (isSettled(payment)) {
          setOutcome({ kind: 'settled', payment });
        } else if (attempts >= MAX_ATTEMPTS) {
          setOutcome({ kind: 'waiting', payment });
        } else {
          setOutcome({ kind: 'checking', payment });
          timer = window.setTimeout(() => void check(), POLL_MS);
        }
      } catch (error) {
        if (stopped || isAbort(error)) return;
        setOutcome({ kind: 'error', message: errorMessage(error) });
      }
    };
    void check();

    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [valid, paymentId, round]);

  const rentLabel = isStaff(me.role) ? 'Go to rent invoices' : 'Go to rent';

  if (!valid) {
    return (
      <EmptyState title="This link does not point to a payment" action={<ButtonLink href={routes.invoices}>{rentLabel}</ButtonLink>}>
        <p>The address is missing the payment it should show. Open the invoice to see whether your payment went through.</p>
      </EmptyState>
    );
  }

  return (
    <div className={styles.outcome} role="status" aria-live="polite">
      {outcome.kind === 'checking' ? (
        <Notice tone="info" title="Checking your payment…">
          <p>This usually takes a few seconds. Please keep this page open.</p>
        </Notice>
      ) : null}

      {outcome.kind === 'settled' ? <Settled payment={outcome.payment} /> : null}

      {outcome.kind === 'waiting' ? (
        <>
          <Notice tone="warn" title="The bank has not confirmed yet">
            <p>Your invoice will update when it does. You do not need to pay again. If money left your account and this has not changed in a few hours, contact your property manager.</p>
          </Notice>
          <div className="cluster">
            <Button variant="primary" onClick={() => setRound((value) => value + 1)}>
              Check again
            </Button>
            {outcome.payment ? <ButtonLink href={routes.invoice(outcome.payment.invoice_id)}>Open the invoice</ButtonLink> : <ButtonLink href={routes.invoices}>{rentLabel}</ButtonLink>}
          </div>
        </>
      ) : null}

      {outcome.kind === 'error' ? (
        <>
          <Notice tone="danger" title="The payment could not be checked">
            <p>{outcome.message}</p>
            <p>This says nothing about the payment itself. Check again before trying to pay a second time.</p>
          </Notice>
          <div className="cluster">
            <Button variant="primary" onClick={() => setRound((value) => value + 1)}>
              Check again
            </Button>
            <ButtonLink href={routes.invoices}>{rentLabel}</ButtonLink>
          </div>
        </>
      ) : null}
    </div>
  );
}

function Settled({ payment }: { payment: Payment }) {
  const amount = formatMoney(payment.amount, payment.currency);
  const invoiceLink = <ButtonLink href={routes.invoice(payment.invoice_id)}>Open invoice {payment.invoice_no}</ButtonLink>;
  const receiptLink = hasReceipt(payment) ? <ButtonLink href={routes.receipt(payment.id)}>View receipt</ButtonLink> : null;

  // A second payment for an invoice that was already settled: the API sends it straight back.
  if (payment.is_duplicate && (payment.status === 'CAPTURED' || payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED')) {
    const returned = payment.status !== 'CAPTURED' && payment.refunded_amount > 0 ? formatMoney(payment.refunded_amount, payment.currency) : amount;
    return (
      <>
        <Notice tone="warn" title="This invoice was already paid, so this payment is being refunded">
          <p>
            Invoice {payment.invoice_no} had been settled by the time this payment of <span className="num strong">{amount}</span> arrived. <span className="num strong">{returned}</span> is being returned
            to the account it came from. You do not need to do anything.
          </p>
          <p>Banks usually take a few working days to show a refund.</p>
        </Notice>
        <div className="cluster">
          <ButtonLink href={routes.invoice(payment.invoice_id)} variant="primary">
            Open invoice {payment.invoice_no}
          </ButtonLink>
          <ButtonLink href={routes.payment(payment.id)}>See the payment and its refund</ButtonLink>
          {receiptLink}
        </div>
      </>
    );
  }

  if (payment.status === 'CAPTURED') {
    return (
      <>
        <Notice tone="ok" title="Payment received">
          <p>
            <span className="num strong">{amount}</span> was received against invoice {payment.invoice_no}.
          </p>
        </Notice>
        <div className="cluster">
          <ButtonLink href={routes.receipt(payment.id)} variant="primary">
            View receipt
          </ButtonLink>
          {invoiceLink}
        </div>
      </>
    );
  }

  if (payment.status === 'FAILED') {
    return (
      <>
        <Notice tone="danger" title="The payment did not go through">
          {payment.failure_reason ? <p className="prose">{payment.failure_reason}</p> : null}
          <p>Nothing was received. Open the invoice to try again.</p>
        </Notice>
        <div className="cluster">
          <ButtonLink href={routes.invoice(payment.invoice_id)} variant="primary">
            Back to invoice {payment.invoice_no}
          </ButtonLink>
        </div>
      </>
    );
  }

  if (payment.status === 'EXPIRED') {
    return (
      <>
        <Notice tone="warn" title="The payment page expired before the payment was made">
          <p>Nothing was paid. Open the invoice to start again.</p>
        </Notice>
        <div className="cluster">
          <ButtonLink href={routes.invoice(payment.invoice_id)} variant="primary">
            Back to invoice {payment.invoice_no}
          </ButtonLink>
        </div>
      </>
    );
  }

  // Refunded or partly refunded for another reason: the payment was received earlier and has since been returned.
  return (
    <>
      <Notice tone="info" title="This payment was received earlier and has since been refunded">
        <p>
          <span className="num strong">{formatMoney(payment.refunded_amount, payment.currency)}</span> of <span className="num">{amount}</span> has been returned.
        </p>
      </Notice>
      <div className="cluster">
        <ButtonLink href={routes.payment(payment.id)} variant="primary">
          See the payment and its refund
        </ButtonLink>
        {invoiceLink}
        {receiptLink}
      </div>
    </>
  );
}
