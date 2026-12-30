import { Body, Controller, Get, Headers, HttpCode, Logger, Module, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Payment, Settlement } from '@pm/types';
import { config } from '../../config.js';
import { Auth, Public, Roles, type AuthContext } from '../../shared/auth.js';
import { Db } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { RequireIdempotencyKey } from '../../shared/idempotency.js';
import { randomToken } from '../../shared/ids.js';
import { rupees } from '../../shared/kernel.js';
import { RateLimiter } from '../../shared/rate-limit.js';
import { UuidPipe, parse, z, zDate, zOptionalText, zPositiveMoney, zText, zUuid } from '../../shared/validation.js';
import { PAYMENT_SELECT } from '../rent/payment.sql.js';
import { RentModule } from '../rent/rent.module.js';
import { PaymentGatewayPort, SandboxGateway } from './gateway.js';
import { PaymentService } from './payment.service.js';

const CreateBody = z.object({ invoice_id: zUuid, amount: zPositiveMoney });
const VerifyBody = z.object({ payment_id: zUuid });
const OfflineBody = z.object({
  invoice_id: zUuid,
  amount: zPositiveMoney,
  mode: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE']),
  reference: zOptionalText(80),
  paid_on: zDate,
  proof_file_id: zUuid.nullish(),
});
const RefundBody = z.object({ amount: zPositiveMoney, reason: zText(500, 3) });
const HistoryQuery = z.object({
  invoice_id: zUuid.optional(),
  status: z.enum(['CREATED', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'EXPIRED', 'PARTIALLY_REFUNDED', 'REFUNDED']).optional(),
});

@Controller()
export class PaymentController {
  private readonly logger = new Logger('Webhook');

  constructor(
    private readonly db: Db,
    private readonly payments: PaymentService,
    private readonly gateway: PaymentGatewayPort,
    private readonly limiter: RateLimiter,
  ) {}

  @Post('payments/create')
  @Roles('TENANT')
  @RequireIdempotencyKey()
  async create(@Auth() auth: AuthContext, @Body() body: unknown, @Headers('idempotency-key') key: string) {
    this.limiter.hit(`pay:${auth.userId}`, 20, 60 * 60_000, 'Too many payment attempts. Try again later.');
    return one(await this.payments.createOnline(auth, parse(CreateBody, body), key));
  }

  @Post('payments/verify')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  @HttpCode(200)
  async verify(@Auth() auth: AuthContext, @Body() body: unknown) {
    return one(await this.payments.status(auth, parse(VerifyBody, body).payment_id));
  }

  /**
   * Called by the gateway, not by a user. Trust comes only from the HMAC-SHA256 signature over the
   * exact bytes received; a request without a valid one changes nothing.
   */
  @Public()
  @Post('payments/webhook')
  @HttpCode(200)
  async webhook(@Req() req: any, @Headers('x-webhook-signature') signature: string | undefined) {
    this.limiter.hit(`webhook:${req.ip}`, 600, 60_000);
    const raw: Buffer | undefined = req.rawBody;
    if (!raw || !this.gateway.verifySignature(raw, signature)) {
      this.logger.warn(`Rejected a webhook with a missing or invalid signature from ${req.ip}`);
      throw new AppError(401, 'SIGNATURE_INVALID', 'The webhook signature is not valid.');
    }
    const event = this.gateway.parseEvent(req.body);
    if (!event) return { received: true, result: 'ignored' };
    return { received: true, result: await this.payments.handleWebhook(event, req.body) };
  }

  @Get('payments/history')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async history(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parse(HistoryQuery, query);
    const params: unknown[] = [];
    const where = [this.payments.scope(auth, params)];
    if (q.invoice_id) {
      params.push(q.invoice_id);
      where.push(`pay.invoice_id = $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`pay.status = $${params.length}`);
    }
    const rows = await this.db.tx(auth, (tx) => tx.query<Payment>(`${PAYMENT_SELECT} AND ${where.join(' AND ')} ORDER BY pay.created_at DESC, pay.id DESC LIMIT 500`, params));
    return list(rows);
  }

  @Post('payments/offline')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  async offline(@Auth() auth: AuthContext, @Body() body: unknown) {
    return one(await this.payments.recordOffline(auth, parse(OfflineBody, body)));
  }

  @Get('payments/:id')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.payments.load(tx, auth, id)));
  }

  @Post('payments/:id/refund')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  async refund(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const input = parse(RefundBody, body);
    return one(await this.payments.refund(auth, id, input.amount, input.reason));
  }

  @Get('payments/:id/receipt')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async receipt(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.payments.receipt(auth, id));
  }

  @Get('settlements')
  @Roles('OWNER', 'ADMIN')
  async settlements(@Auth() auth: AuthContext) {
    const rows = await this.db.tx(auth, (tx) =>
      tx.query<Settlement>(
        `SELECT s.id, s.payment_id, pay.payment_no, s.gross_amount, s.platform_fee_amount, s.gateway_fee_amount, s.net_amount, s.status,
                s.bank_reference, s.settled_at, s.created_at
         FROM settlements s JOIN payments pay ON pay.id = s.payment_id ORDER BY s.created_at DESC LIMIT 500`,
      ),
    );
    return list(rows);
  }
}

// ---------------------------------------------------------------------------------------------
// Sandbox checkout: a development stand-in for the gateway's hosted payment page.
// ---------------------------------------------------------------------------------------------

const escapeHtml = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function page(title: string, body: string, refreshTo?: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">${refreshTo ? `<meta http-equiv="refresh" content="3;url=${escapeHtml(refreshTo)}">` : ''}
<title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #f6f4ef; color: #1c1b19; }
  main { max-width: 26rem; margin: 0 auto; padding: 2rem 1.25rem; }
  .note { border: 1px solid #c9a227; background: #fff8dc; padding: .75rem 1rem; border-radius: 6px; font-size: .9rem; }
  .card { background: #fff; border: 1px solid #dcd8cf; border-radius: 8px; padding: 1.25rem; margin: 1.25rem 0; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: .35rem 1rem; margin: 0; } dt { color: #6b675f; } dd { margin: 0; text-align: right; }
  .amount { font-size: 2rem; font-variant-numeric: tabular-nums; margin: 0 0 1rem; }
  button { display: block; width: 100%; padding: .8rem 1rem; margin-top: .6rem; font: inherit; border-radius: 6px; border: 1px solid #1c1b19; background: #fff; cursor: pointer; }
  button.primary { background: #1f5f4a; border-color: #1f5f4a; color: #fff; }
  button:focus-visible, a:focus-visible { outline: 3px solid #2a7de1; outline-offset: 2px; }
  a { color: #1f5f4a; }
</style></head><body><main>${body}</main></body></html>`;
}

@Public()
@Controller('sandbox/checkout')
export class SandboxCheckoutController {
  constructor(
    private readonly db: Db,
    private readonly gateway: SandboxGateway,
  ) {}

  private async find(orderId: string) {
    if (config().isProduction || !/^sbx_order_[\w-]{8,40}$/.test(orderId)) throw AppError.notFound();
    const orgId = (await this.db.pool.query('SELECT platform_payment_org($1, $2) AS id', ['sandbox', orderId])).rows[0]?.id as string | null;
    if (!orgId) throw AppError.notFound();
    const payment = await this.db.tx({ orgId }, (tx) =>
      tx.one<any>(
        `SELECT pay.id, pay.payment_no, pay.amount, pay.status, pay.expires_at < now() AS expired, i.invoice_no, o.name AS organization_name
         FROM payments pay JOIN invoices i ON i.id = pay.invoice_id JOIN organizations o ON o.id = pay.organization_id
         WHERE pay.gateway = 'sandbox' AND pay.gateway_order_id = $1`,
        [orderId],
      ),
    );
    if (!payment) throw AppError.notFound();
    return payment;
  }

  private returnUrl(paymentId: string): string {
    return `${config().webUrl}/payments/return?payment_id=${paymentId}`;
  }

  @Get(':orderId')
  async show(@Param('orderId') orderId: string, @Res() res: any) {
    const payment = await this.find(orderId);
    const open = payment.status === 'PENDING' && !payment.expired;
    const actions = open
      ? `<form method="post" action="/api/v1/sandbox/checkout/${escapeHtml(orderId)}/success"><button class="primary" type="submit">Pay ${escapeHtml(rupees(payment.amount))}</button></form>
         <form method="post" action="/api/v1/sandbox/checkout/${escapeHtml(orderId)}/failure"><button type="submit">Simulate a failed payment</button></form>
         <form method="post" action="/api/v1/sandbox/checkout/${escapeHtml(orderId)}/duplicate"><button type="submit">Pay, and deliver the webhook twice</button></form>`
      : `<p>This payment is no longer open (${escapeHtml(payment.status.toLowerCase())}).</p><p><a href="${escapeHtml(this.returnUrl(payment.id))}">Return to the app</a></p>`;
    res.type('html').send(
      page(
        'Sandbox checkout',
        `<p class="note"><strong>Sandbox gateway.</strong> No money moves. In production this page is the payment gateway's own checkout.</p>
         <div class="card"><p class="amount">${escapeHtml(rupees(payment.amount))}</p>
         <dl><dt>Pay to</dt><dd>${escapeHtml(payment.organization_name)}</dd><dt>Invoice</dt><dd>${escapeHtml(payment.invoice_no)}</dd><dt>Payment</dt><dd>${escapeHtml(payment.payment_no)}</dd></dl></div>
         ${actions}`,
      ),
    );
  }

  /** Plays the gateway's part: sends a signed webhook to the API, then returns the payer to the app. */
  @Post(':orderId/:outcome')
  @HttpCode(200)
  async complete(@Param('orderId') orderId: string, @Param('outcome') outcome: string, @Res() res: any) {
    if (!['success', 'failure', 'duplicate'].includes(outcome)) throw AppError.notFound();
    const payment = await this.find(orderId);
    if (payment.status !== 'PENDING' || payment.expired) throw AppError.conflict('PAYMENT_NOT_OPEN', 'This payment is no longer open.');

    const event = JSON.stringify({
      id: `sbx_evt_${randomToken(12)}`,
      type: outcome === 'failure' ? 'payment.failed' : 'payment.captured',
      order_id: orderId,
      payment_id: `sbx_pay_${randomToken(12)}`,
      amount: payment.amount,
      method: 'UPI',
      ...(outcome === 'failure' ? { failure_code: 'PAYMENT_DECLINED', failure_reason: 'The bank declined the payment (simulated).' } : {}),
      created_at: new Date().toISOString(),
    });
    const deliver = () =>
      fetch(`http://127.0.0.1:${config().port}/api/v1/payments/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-signature': this.gateway.sign(event) },
        body: event,
      });
    const first = await deliver();
    if (outcome === 'duplicate') await deliver();
    if (!first.ok) throw new AppError(502, 'GATEWAY_UNAVAILABLE', 'The sandbox could not deliver its webhook.');

    const back = this.returnUrl(payment.id);
    res.type('html').send(
      page(
        'Sandbox checkout',
        `<p class="note"><strong>Sandbox gateway.</strong> ${outcome === 'failure' ? 'A failed payment was simulated.' : 'A successful payment was simulated.'}</p>
         <p>Returning you to the app. <a href="${escapeHtml(back)}">Continue</a></p>`,
        back,
      ),
    );
  }
}

@Module({
  imports: [RentModule],
  controllers: [PaymentController, SandboxCheckoutController],
  providers: [PaymentService, SandboxGateway, { provide: PaymentGatewayPort, useExisting: SandboxGateway }],
  exports: [PaymentService],
})
export class PaymentModule {}
