import { Injectable, Logger } from '@nestjs/common';
import type { CreatePaymentResponse, Payment, Receipt } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, Events, Notifier, nextReference, rupees, type Actor } from '../../shared/kernel.js';
import { todayIn } from '../../shared/sql.js';
import { FilesService } from '../files/files.module.js';
import { PAYMENT_SELECT } from '../rent/payment.sql.js';
import { PAYABLE_STATUSES, RentService } from '../rent/rent.service.js';
import { PaymentGatewayPort, type GatewayEvent } from './gateway.js';

const ORDER_TTL_MINUTES = 15;

@Injectable()
export class PaymentService {
  private readonly logger = new Logger('Payments');

  constructor(
    private readonly db: Db,
    private readonly gateway: PaymentGatewayPort,
    private readonly rent: RentService,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
    private readonly events: Events,
    private readonly files: FilesService,
  ) {}

  /** SQL condition restricting payments (aliases of PAYMENT_SELECT) to what the caller may see. */
  scope(auth: AuthContext, params: unknown[]): string {
    if (auth.role === 'TENANT') {
      params.push(auth.userId);
      return `t.user_id = $${params.length}`;
    }
    return this.access.propertyFilter(auth, 'u.property_id', params);
  }

  async load(tx: Tx, auth: AuthContext, id: string): Promise<Payment> {
    const params: unknown[] = [id];
    const row = await tx.one<Payment>(`${PAYMENT_SELECT} AND pay.id = $1 AND ${this.scope(auth, params)}`, params);
    if (!row) throw AppError.notFound('Payment');
    return row;
  }

  private async transaction(tx: Tx, paymentId: string, type: string, status: string, amount: number, reference?: string | null, eventId?: string | null, payload?: unknown) {
    await tx.exec(
      `INSERT INTO payment_transactions (id, organization_id, payment_id, type, status, amount, gateway_reference, gateway_event_id, raw_payload)
       VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8)`,
      [uuidv7(), paymentId, type, status, amount, reference ?? null, eventId ?? null, payload ? JSON.stringify(payload) : null],
    );
  }

  // -- Online payments --------------------------------------------------------------------------

  /**
   * Starts an online payment for one of the tenant's invoices. The amount is checked against the
   * invoice on the server; the client's figure is never trusted. No card or bank detail passes
   * through this API: the payer enters those on the gateway's page.
   */
  async createOnline(auth: AuthContext, input: { invoice_id: string; amount: number }, idempotencyKey: string): Promise<CreatePaymentResponse> {
    return this.db.tx(auth, async (tx) => {
      const tenant = await this.access.tenantOf(tx, auth);
      const invoice = await tx.one<any>(
        `SELECT i.id, i.invoice_no, i.status, i.total_amount, i.amount_paid, i.currency, i.tenant_id, l.partial_payment_allowed, l.min_partial_amount
         FROM invoices i JOIN leases l ON l.id = i.lease_id WHERE i.id = $1 AND i.tenant_id = $2 FOR UPDATE OF i`,
        [input.invoice_id, tenant.id],
      );
      if (!invoice) throw AppError.notFound('Invoice');
      if (invoice.status === 'PAID') throw AppError.conflict('INVOICE_ALREADY_PAID', 'This invoice is already paid.');
      if (!PAYABLE_STATUSES.includes(invoice.status)) throw AppError.conflict('INVOICE_NOT_PAYABLE', 'This invoice cannot be paid.');

      const balance = invoice.total_amount - invoice.amount_paid;
      const partialOk = invoice.partial_payment_allowed && input.amount >= Math.min(invoice.min_partial_amount ?? 1, balance);
      if (input.amount > balance || (input.amount < balance && !partialOk)) {
        throw AppError.unprocessable(
          'AMOUNT_NOT_ALLOWED',
          invoice.partial_payment_allowed
            ? `Pay between ${rupees(Math.min(invoice.min_partial_amount ?? 1, balance))} and ${rupees(balance)}.`
            : `This invoice must be paid in full: ${rupees(balance)}.`,
        );
      }

      // An attempt left open is closed before a new one starts, so one invoice has one live checkout.
      await tx.exec(`UPDATE payments SET status = 'EXPIRED', version = version + 1 WHERE invoice_id = $1 AND status IN ('CREATED','PENDING')`, [invoice.id]);

      const id = uuidv7();
      const paymentNo = await nextReference(tx, 'PAY');
      const expiresAt = new Date(Date.now() + ORDER_TTL_MINUTES * 60_000);
      let order;
      try {
        order = await this.gateway.createOrder({ paymentNo, amount: input.amount, currency: invoice.currency, expiresAt });
      } catch (err) {
        this.logger.error('Gateway order creation failed', (err as Error).stack);
        throw new AppError(502, 'GATEWAY_UNAVAILABLE', 'The payment service is not responding. Nothing was charged; try again shortly.');
      }
      await tx.exec(
        `INSERT INTO payments (id, organization_id, payment_no, invoice_id, payer_tenant_id, amount, currency, mode, status, gateway,
                               gateway_order_id, idempotency_key, expires_at)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, 'ONLINE', 'PENDING', $7, $8, $9, $10)`,
        [id, paymentNo, invoice.id, tenant.id, input.amount, invoice.currency, this.gateway.name, order.orderId, idempotencyKey, expiresAt],
      );
      await this.transaction(tx, id, 'ORDER_CREATED', 'SUCCESS', input.amount, order.orderId);
      await this.audit.record(tx, auth, {
        action: 'payment.initiated',
        resourceType: 'PAYMENT',
        resourceId: id,
        resourceRef: paymentNo,
        newValue: { invoice_no: invoice.invoice_no, amount: input.amount, gateway: this.gateway.name },
      });
      return {
        payment: await this.load(tx, auth, id),
        checkout: { gateway: this.gateway.name, order_id: order.orderId, checkout_url: order.checkoutUrl, expires_at: expiresAt.toISOString() },
      };
    });
  }

  /** The payment's current state. An open attempt past its time limit is closed here. */
  async status(auth: AuthContext, id: string): Promise<Payment> {
    return this.db.tx(auth, async (tx) => {
      await this.load(tx, auth, id);
      await tx.exec(`UPDATE payments SET status = 'EXPIRED', version = version + 1 WHERE id = $1 AND status IN ('CREATED','PENDING') AND expires_at < now()`, [id]);
      return this.load(tx, auth, id);
    });
  }

  /**
   * Handles a gateway webhook. This, not the browser returning from checkout, is what settles an
   * invoice. The caller has already verified the signature over the raw body.
   * Returns 'duplicate' when the event was handled before.
   */
  async handleWebhook(event: GatewayEvent, payload: unknown): Promise<'processed' | 'duplicate' | 'ignored'> {
    const provider = this.gateway.name;
    // The unique key on (provider, event_id) is what makes a replayed webhook harmless.
    const record = (
      await this.db.pool.query(
        `INSERT INTO webhook_events (id, provider, event_id, event_type, signature_valid, payload)
         VALUES ($1, $2, $3, $4, true, $5)
         ON CONFLICT (provider, event_id) DO UPDATE SET attempts = webhook_events.attempts + 1
         RETURNING id, status`,
        [uuidv7(), provider, event.eventId, event.type, JSON.stringify(payload)],
      )
    ).rows[0];
    if (record.status === 'PROCESSED' || record.status === 'IGNORED') return 'duplicate';

    const finish = (status: string, error: string | null = null) =>
      this.db.pool.query('UPDATE webhook_events SET status = $2, last_error = $3, processed_at = now() WHERE id = $1', [record.id, status, error]);

    const orgId = (await this.db.pool.query('SELECT platform_payment_org($1, $2) AS id', [provider, event.orderId])).rows[0]?.id as string | null;
    if (!orgId) {
      await finish('IGNORED', 'Unknown order');
      return 'ignored';
    }
    try {
      await this.db.tx({ orgId }, (tx) => (event.type === 'payment.captured' ? this.capture(tx, event, payload) : this.fail(tx, event, payload)));
      await finish('PROCESSED');
      return 'processed';
    } catch (err) {
      await finish('FAILED', (err as Error).message.slice(0, 500));
      throw err;
    }
  }

  private async capture(tx: Tx, event: GatewayEvent, payload: unknown): Promise<void> {
    const actor: Actor = { webhook: this.gateway.name };
    const payment = await tx.one<any>('SELECT * FROM payments WHERE gateway = $1 AND gateway_order_id = $2 FOR UPDATE', [this.gateway.name, event.orderId]);
    if (!payment) return;
    // A second event for a payment that is already settled changes nothing.
    if (['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(payment.status)) return;
    if (event.amount !== payment.amount) {
      throw new Error(`Amount mismatch on ${payment.payment_no}: gateway reported ${event.amount}, order was for ${payment.amount}`);
    }

    const today = todayIn();
    const receiptNo = await nextReference(tx, 'RCT');
    const invoice = await tx.one<any>('SELECT invoice_no, tenant_id, unit_id FROM invoices WHERE id = $1', [payment.invoice_id]);
    const result = await this.rent.applyPayment(tx, payment.invoice_id, payment.amount, today);
    // Nothing could be applied: the invoice was settled some other way while this checkout was open.
    const duplicate = result.applied === 0;

    await tx.exec(
      `UPDATE payments SET status = 'CAPTURED', gateway_payment_id = $2, method = $3, captured_at = now(), paid_on = $4, receipt_no = $5,
              applied_amount = $6, is_duplicate = $7, version = version + 1 WHERE id = $1`,
      [payment.id, event.gatewayPaymentId || null, event.method, today, receiptNo, result.applied, duplicate],
    );
    await this.transaction(tx, payment.id, 'CAPTURE', 'SUCCESS', payment.amount, event.gatewayPaymentId, event.eventId, payload);
    await this.audit.record(tx, actor, {
      action: 'payment.captured',
      resourceType: 'PAYMENT',
      resourceId: payment.id,
      resourceRef: payment.payment_no,
      oldValue: { status: payment.status },
      newValue: { status: 'CAPTURED', amount: payment.amount, applied_amount: result.applied, invoice_status: result.status },
    });
    await this.events.emit(tx, 'payment.captured', 'PAYMENT', payment.id, { payment_no: payment.payment_no, amount: payment.amount, invoice_id: payment.invoice_id });
    const tenantUser = await this.notifier.tenantUserId(tx, payment.payer_tenant_id);

    if (duplicate) {
      // The money was taken twice for one invoice: send the second payment straight back.
      await this.refundInternal(tx, actor, { ...payment, status: 'CAPTURED', gateway_payment_id: event.gatewayPaymentId, applied_amount: 0, refunded_amount: 0 }, payment.amount, 'Duplicate payment: the invoice was already settled', null);
      await this.notifier.notify(tx, {
        userIds: [tenantUser, ...(await this.notifier.ownerIds(tx))],
        category: 'RENT',
        title: `Duplicate payment ${payment.payment_no} is being refunded`,
        body: `Invoice ${invoice.invoice_no} was already settled, so ${rupees(payment.amount)} is being returned in full.`,
        entityType: 'PAYMENT',
        entityId: payment.id,
        priority: 'HIGH',
      });
      return;
    }

    await this.settle(tx, payment.id, payment.amount);
    const unit = await tx.one<{ property_id: string }>('SELECT property_id FROM units WHERE id = $1', [invoice.unit_id]);
    await this.notifier.notify(tx, {
      userIds: [tenantUser],
      category: 'RENT',
      title: `Payment of ${rupees(payment.amount)} received`,
      body: `Receipt ${receiptNo} for invoice ${invoice.invoice_no}.${result.excess > 0 ? ` ${rupees(result.excess)} is held as credit for your next invoice.` : ''}`,
      entityType: 'PAYMENT',
      entityId: payment.id,
    });
    await this.notifier.notify(tx, {
      userIds: [...(await this.notifier.ownerIds(tx)), ...(await this.notifier.managerIds(tx, unit!.property_id))],
      category: 'RENT',
      title: `Rent received: ${rupees(payment.amount)}`,
      body: `Invoice ${invoice.invoice_no} is now ${result.status === 'PAID' ? 'paid' : 'partly paid'}.`,
      entityType: 'INVOICE',
      entityId: payment.invoice_id,
    });
  }

  private async fail(tx: Tx, event: GatewayEvent, payload: unknown): Promise<void> {
    const payment = await tx.one<any>('SELECT * FROM payments WHERE gateway = $1 AND gateway_order_id = $2 FOR UPDATE', [this.gateway.name, event.orderId]);
    if (!payment || !['CREATED', 'PENDING', 'AUTHORIZED'].includes(payment.status)) return;
    await tx.exec('UPDATE payments SET status = \'FAILED\', gateway_payment_id = $2, failure_code = $3, failure_reason = $4, version = version + 1 WHERE id = $1', [
      payment.id,
      event.gatewayPaymentId || null,
      event.failureCode ?? 'PAYMENT_FAILED',
      event.failureReason ?? 'The payment did not go through.',
    ]);
    await this.transaction(tx, payment.id, 'FAILURE', 'FAILED', payment.amount, event.gatewayPaymentId, event.eventId, payload);
    await this.audit.record(tx, { webhook: this.gateway.name }, {
      action: 'payment.failed',
      resourceType: 'PAYMENT',
      resourceId: payment.id,
      resourceRef: payment.payment_no,
      oldValue: { status: payment.status },
      newValue: { status: 'FAILED', failure_code: event.failureCode ?? 'PAYMENT_FAILED' },
    });
    await this.notifier.notify(tx, {
      userIds: [await this.notifier.tenantUserId(tx, payment.payer_tenant_id)],
      category: 'RENT',
      title: `Payment of ${rupees(payment.amount)} did not go through`,
      body: 'Nothing was recorded against your invoice. If money left your account, your bank returns it automatically. You can try again.',
      entityType: 'INVOICE',
      entityId: payment.invoice_id,
      priority: 'HIGH',
    });
  }

  /**
   * Records what the gateway will pay out to the owner. The platform never holds the rent: the
   * gateway settles straight to the owner's account, and this row tracks that payout.
   */
  private async settle(tx: Tx, paymentId: string, amount: number): Promise<void> {
    await tx.exec(
      `INSERT INTO settlements (id, organization_id, payment_id, owner_user_id, gross_amount, net_amount)
       SELECT $1, app_org(), $2, o.account_owner_user_id, $3, $3 FROM organizations o WHERE o.id = app_org()
       ON CONFLICT (payment_id, owner_user_id) DO NOTHING`,
      [uuidv7(), paymentId, amount],
    );
  }

  // -- Offline payments -------------------------------------------------------------------------

  async recordOffline(
    auth: AuthContext,
    input: { invoice_id: string; amount: number; mode: string; reference: string | null; paid_on: string; proof_file_id?: string | null },
  ): Promise<Payment> {
    return this.db.tx(auth, async (tx) => {
      await this.rent.load(tx, auth, input.invoice_id);
      const invoice = await tx.one<any>('SELECT id, invoice_no, status, tenant_id, currency FROM invoices WHERE id = $1 FOR UPDATE', [input.invoice_id]);
      if (invoice.status === 'PAID') throw AppError.conflict('INVOICE_ALREADY_PAID', 'This invoice is already paid.');
      if (!PAYABLE_STATUSES.includes(invoice.status)) throw AppError.conflict('INVOICE_NOT_PAYABLE', 'A payment cannot be recorded against this invoice.');
      const today = todayIn();
      if (input.paid_on > today) throw AppError.unprocessable('VALIDATION_FAILED', 'The payment date cannot be in the future.', [{ field: 'paid_on', code: 'INVALID', message: 'Cannot be in the future' }]);
      if (input.proof_file_id) await this.files.requireClean(tx, auth, input.proof_file_id);

      const id = uuidv7();
      const paymentNo = await nextReference(tx, 'PAY');
      const receiptNo = await nextReference(tx, 'RCT');
      const result = await this.rent.applyPayment(tx, invoice.id, input.amount, today);
      await tx.exec(
        `INSERT INTO payments (id, organization_id, payment_no, invoice_id, payer_tenant_id, amount, currency, mode, status, recorded_by,
                               proof_file_id, reference, paid_on, captured_at, applied_amount, receipt_no)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, 'CAPTURED', $8, $9, $10, $11, now(), $12, $13)`,
        [id, paymentNo, invoice.id, invoice.tenant_id, input.amount, invoice.currency, input.mode, auth.userId, input.proof_file_id ?? null, input.reference, input.paid_on, result.applied, receiptNo],
      );
      await this.transaction(tx, id, 'CAPTURE', 'SUCCESS', input.amount, input.reference);
      await this.audit.record(tx, auth, {
        action: 'payment.recorded_offline',
        resourceType: 'PAYMENT',
        resourceId: id,
        resourceRef: paymentNo,
        newValue: { invoice_no: invoice.invoice_no, amount: input.amount, mode: input.mode, paid_on: input.paid_on, applied_amount: result.applied, credit_amount: result.excess },
      });
      await this.events.emit(tx, 'payment.captured', 'PAYMENT', id, { payment_no: paymentNo, amount: input.amount, invoice_id: invoice.id });
      await this.notifier.notify(tx, {
        userIds: [await this.notifier.tenantUserId(tx, invoice.tenant_id)],
        category: 'RENT',
        title: `Payment of ${rupees(input.amount)} recorded`,
        body: `Receipt ${receiptNo} for invoice ${invoice.invoice_no}.${result.excess > 0 ? ` ${rupees(result.excess)} is held as credit for your next invoice.` : ''}`,
        entityType: 'PAYMENT',
        entityId: id,
      });
      return this.load(tx, auth, id);
    });
  }

  // -- Refunds and receipts ---------------------------------------------------------------------

  private async refundInternal(tx: Tx, actor: Actor, payment: any, amount: number, reason: string, requestedBy: string | null): Promise<void> {
    const refundable = payment.amount - payment.refunded_amount;
    if (amount > refundable) throw AppError.unprocessable('REFUND_EXCEEDS_PAYMENT', `At most ${rupees(refundable)} of this payment can be refunded.`);

    let gatewayRefundId: string | null = null;
    if (payment.mode === 'ONLINE') {
      try {
        gatewayRefundId = (await this.gateway.refund({ gatewayPaymentId: payment.gateway_payment_id, amount, reference: payment.payment_no })).refundId;
      } catch (err) {
        this.logger.error('Gateway refund failed', (err as Error).stack);
        throw new AppError(502, 'GATEWAY_UNAVAILABLE', 'The payment service is not responding. The refund was not made; try again shortly.');
      }
    }
    await tx.exec(
      `INSERT INTO refunds (id, organization_id, payment_id, amount, reason, status, gateway_refund_id, requested_by, approved_by)
       VALUES ($1, app_org(), $2, $3, $4, 'PROCESSED', $5, $6, $6)`,
      [uuidv7(), payment.id, amount, reason, gatewayRefundId, requestedBy],
    );
    // Take the money back off the invoice first, then off any credit the payment created.
    const reverse = Math.min(amount, payment.applied_amount);
    const refunded = payment.refunded_amount + amount;
    await tx.exec('UPDATE payments SET refunded_amount = $2, applied_amount = applied_amount - $3, status = $4, version = version + 1 WHERE id = $1', [
      payment.id,
      refunded,
      reverse,
      refunded === payment.amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
    ]);
    await this.rent.reversePayment(tx, payment.invoice_id, reverse, todayIn());
    if (amount > reverse) {
      await tx.exec(
        `UPDATE leases SET credit_balance_amount = GREATEST(credit_balance_amount - $2, 0), version = version + 1
         WHERE id = (SELECT lease_id FROM invoices WHERE id = $1)`,
        [payment.invoice_id, amount - reverse],
      );
    }
    await tx.exec(`UPDATE settlements SET status = 'REVERSED' WHERE payment_id = $1 AND $2`, [payment.id, refunded === payment.amount]);
    await this.transaction(tx, payment.id, 'REFUND', 'SUCCESS', amount, gatewayRefundId);
    await this.audit.record(tx, actor, {
      action: 'payment.refunded',
      resourceType: 'PAYMENT',
      resourceId: payment.id,
      resourceRef: payment.payment_no,
      oldValue: { refunded_amount: payment.refunded_amount },
      newValue: { refunded_amount: refunded },
      reason,
    });
  }

  async refund(auth: AuthContext, id: string, amount: number, reason: string): Promise<Payment> {
    return this.db.tx(auth, async (tx) => {
      await this.load(tx, auth, id);
      const payment = await tx.one<any>('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [id]);
      if (!['CAPTURED', 'PARTIALLY_REFUNDED'].includes(payment.status)) throw AppError.invalidTransition('PAYMENT', payment.status, 'refund it');
      await this.refundInternal(tx, auth, payment, amount, reason, auth.userId);
      await this.notifier.notify(tx, {
        userIds: [await this.notifier.tenantUserId(tx, payment.payer_tenant_id)],
        category: 'RENT',
        title: `Refund of ${rupees(amount)} for payment ${payment.payment_no}`,
        body: payment.mode === 'ONLINE' ? 'It returns to the account you paid from, usually within 5 to 7 working days.' : 'Your property manager will hand it over directly.',
        entityType: 'PAYMENT',
        entityId: id,
      });
      return this.load(tx, auth, id);
    });
  }

  async receipt(auth: AuthContext, id: string): Promise<Receipt> {
    return this.db.tx(auth, async (tx) => {
      await this.load(tx, auth, id);
      const row = await tx.one<any>(
        `SELECT pay.receipt_no, pay.payment_no, i.invoice_no, o.name AS organization_name, t.full_name AS tenant_name, p.name AS property_name,
                p.name || ' / ' || u.unit_number AS unit_label, i.period_start, i.period_end, pay.amount, pay.currency, pay.mode, pay.method,
                pay.reference, pay.captured_at, i.total_amount AS invoice_total_amount, i.total_amount - i.amount_paid AS invoice_balance_amount
         FROM payments pay JOIN invoices i ON i.id = pay.invoice_id JOIN tenants t ON t.id = pay.payer_tenant_id
         JOIN units u ON u.id = i.unit_id JOIN properties p ON p.id = u.property_id JOIN organizations o ON o.id = pay.organization_id
         WHERE pay.id = $1 AND pay.receipt_no IS NOT NULL AND pay.status IN ('CAPTURED','PARTIALLY_REFUNDED','REFUNDED')`,
        [id],
      );
      if (!row) throw AppError.conflict('PAYMENT_NOT_CAPTURED', 'A receipt exists only for a payment that was received.');
      return row as Receipt;
    });
  }
}
