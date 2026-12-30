import { Injectable } from '@nestjs/common';
import { config } from '../../config.js';
import { hmac, randomToken, safeEqual } from '../../shared/ids.js';

export interface GatewayOrder {
  orderId: string;
  /** Where the payer's browser goes to pay. The payer's card or UPI details are entered there, never here. */
  checkoutUrl: string;
}

export interface GatewayEvent {
  eventId: string;
  type: 'payment.captured' | 'payment.failed';
  orderId: string;
  gatewayPaymentId: string;
  amount: number;
  method: 'UPI' | 'CARD' | 'NETBANKING' | 'WALLET' | null;
  failureCode?: string;
  failureReason?: string;
}

/**
 * What the platform needs from a payment gateway. Razorpay and Cashfree adapters implement the
 * same port; the rest of the code never names a provider.
 */
export abstract class PaymentGatewayPort {
  abstract readonly name: string;
  abstract createOrder(input: { paymentNo: string; amount: number; currency: string; expiresAt: Date }): Promise<GatewayOrder>;
  /** True only when the signature matches the exact bytes received. */
  abstract verifySignature(rawBody: Buffer, signature: string | undefined): boolean;
  /** Reads a verified webhook body. Returns null for event types the platform does not act on. */
  abstract parseEvent(body: unknown): GatewayEvent | null;
  abstract refund(input: { gatewayPaymentId: string; amount: number; reference: string }): Promise<{ refundId: string }>;
}

/**
 * A stand-in gateway for development. It moves no money. It signs its webhooks with
 * HMAC-SHA256 exactly as a real gateway does, so the verification path is the real one.
 * The API refuses to start with this gateway when NODE_ENV=production (see config.ts).
 */
@Injectable()
export class SandboxGateway extends PaymentGatewayPort {
  readonly name = 'sandbox';

  async createOrder(): Promise<GatewayOrder> {
    const orderId = `sbx_order_${randomToken(12)}`;
    return { orderId, checkoutUrl: `${config().webUrl}/api/v1/sandbox/checkout/${orderId}` };
  }

  sign(rawBody: string | Buffer): string {
    return hmac(config().sandboxWebhookSecret, rawBody.toString('utf8'));
  }

  verifySignature(rawBody: Buffer, signature: string | undefined): boolean {
    return typeof signature === 'string' && safeEqual(signature, this.sign(rawBody));
  }

  parseEvent(body: any): GatewayEvent | null {
    if (!body || typeof body.id !== 'string' || typeof body.order_id !== 'string') return null;
    if (body.type !== 'payment.captured' && body.type !== 'payment.failed') return null;
    if (!Number.isSafeInteger(body.amount) || body.amount <= 0) return null;
    return {
      eventId: body.id,
      type: body.type,
      orderId: body.order_id,
      gatewayPaymentId: String(body.payment_id ?? ''),
      amount: body.amount,
      method: ['UPI', 'CARD', 'NETBANKING', 'WALLET'].includes(body.method) ? body.method : null,
      failureCode: typeof body.failure_code === 'string' ? body.failure_code.slice(0, 60) : undefined,
      failureReason: typeof body.failure_reason === 'string' ? body.failure_reason.slice(0, 200) : undefined,
    };
  }

  async refund(): Promise<{ refundId: string }> {
    return { refundId: `sbx_refund_${randomToken(12)}` };
  }
}
