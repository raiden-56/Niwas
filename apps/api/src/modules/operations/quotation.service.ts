import { Injectable } from '@nestjs/common';
import type { Quotation, VendorDashboard, VendorQuotationRequest } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { AuditService, assertVersion, ifMatchVersion, nextReference } from '../../shared/kernel.js';
import { z, zDate, zMoney, zOptionalText, zText, zUuid } from '../../shared/validation.js';
import {
  QUOTATION_REQUEST_STATUSES,
  QUOTING_OPEN,
  computeQuotation,
  includes,
  type ComputedQuotation,
  type ItemInput,
  type QuotationRow,
  type RequestRow,
  type Viewer,
} from './ops.common.js';
import { OpsCore } from './ops.core.js';
import { OpsReader, orgToday } from './ops.reader.js';

const ItemBody = z.object({
  item_type: z.enum(['MATERIAL', 'LABOUR', 'OTHER']),
  description: zText(300, 2),
  quantity: z
    .number()
    .positive()
    .max(99_999_999.99)
    .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, 'At most two decimal places'),
  unit: zOptionalText(20),
  unit_price_amount: zMoney,
  tax_rate_bp: z.number().int().min(0).max(10000).optional(),
});
// No total is accepted from the vendor: every amount is computed from the items.
const QuotationFields = {
  items: z.array(ItemBody).min(1).max(50),
  discount_amount: zMoney.optional(),
  estimated_days: z.number().int().min(1).max(365),
  warranty_days: z.number().int().min(0).max(3650).nullish(),
  valid_until: zDate,
  notes: zOptionalText(2000),
};
export const CreateQuotationBody = z.object({ quotation_request_id: zUuid, ...QuotationFields });
export const UpdateQuotationBody = z.object(QuotationFields).partial();
export const QuotationRequestQuery = z.object({ status: z.enum(QUOTATION_REQUEST_STATUSES).optional() });

interface QuotationRequestRow {
  id: string;
  maintenance_request_id: string;
  vendor_id: string;
  status: (typeof QUOTATION_REQUEST_STATUSES)[number];
  respond_by: Date;
}

/**
 * The vendor's side of quotations. Quotations are sealed: every read and write here is limited to
 * the calling vendor's own rows, and anything else answers 404.
 */
@Injectable()
export class QuotationService {
  constructor(
    private readonly db: Db,
    private readonly reader: OpsReader,
    private readonly core: OpsCore,
    private readonly audit: AuditService,
  ) {}

  // -- Quotation requests -----------------------------------------------------------------------------

  listRequests(auth: AuthContext, status?: string): Promise<VendorQuotationRequest[]> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      return status ? this.reader.vendorRequests(tx, viewer, ['qr.status = $1'], [status]) : this.reader.vendorRequests(tx, viewer, [], []);
    });
  }

  /** Opening a request for the first time marks it VIEWED, so the manager can see it was read. */
  getRequest(auth: AuthContext, id: string): Promise<VendorQuotationRequest> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const opened = await tx.exec(`UPDATE quotation_requests SET status = 'VIEWED', viewed_at = now() WHERE id = $1 AND vendor_id = $2 AND status = 'SENT'`, [
        id,
        viewer.vendorId,
      ]);
      const view = await this.reader.vendorRequest(tx, viewer, id);
      if (opened > 0) {
        await this.audit.record(tx, auth, {
          action: 'quotation_request.viewed',
          resourceType: 'QUOTATION_REQUEST',
          resourceId: id,
          resourceRef: view.reference_no,
          oldValue: { status: 'SENT' },
          newValue: { status: 'VIEWED' },
        });
      }
      return view;
    });
  }

  declineRequest(auth: AuthContext, id: string, reason: string): Promise<VendorQuotationRequest> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const { req, qr } = await this.lockRequestOf(tx, viewer, id);
      if (qr.status !== 'SENT' && qr.status !== 'VIEWED') throw AppError.invalidTransition('QUOTATION', qr.status, 'decline the request');

      await tx.exec(`UPDATE quotation_requests SET status = 'DECLINED', responded_at = now() WHERE id = $1`, [qr.id]);
      const drafts = await tx.query<QuotationRow>(`SELECT * FROM quotations WHERE quotation_request_id = $1 AND status = 'DRAFT' FOR UPDATE`, [qr.id]);
      for (const draft of drafts) await this.core.moveQuotation(tx, auth, draft, 'EXPIRED', 'expire', 'quotation.expired', { reason: 'The quotation request was declined.' });
      await this.audit.record(tx, auth, {
        action: 'quotation_request.declined',
        resourceType: 'QUOTATION_REQUEST',
        resourceId: qr.id,
        resourceRef: req.reference_no,
        oldValue: { status: qr.status },
        newValue: { status: 'DECLINED' },
        reason,
      });
      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'QUOTATION',
        title: `A vendor will not quote for ${req.reference_no}`,
        body: `A vendor declined to quote for "${req.title}": ${reason}`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
      return this.reader.vendorRequest(tx, viewer, id);
    });
  }

  /** Finds the vendor's own quotation request (404 otherwise) and locks request, then quotation request. */
  private async lockRequestOf(tx: Tx, viewer: Viewer, quotationRequestId: string): Promise<{ req: RequestRow; qr: QuotationRequestRow }> {
    const found = await tx.one<{ maintenance_request_id: string }>(
      'SELECT maintenance_request_id FROM quotation_requests WHERE id = $1 AND vendor_id = $2',
      [quotationRequestId, viewer.vendorId],
    );
    if (!found || !viewer.vendorId) throw AppError.notFound('Quotation request');
    const req = await this.core.lockRequest(tx, found.maintenance_request_id);
    const qr = await tx.one<QuotationRequestRow>('SELECT * FROM quotation_requests WHERE id = $1 FOR UPDATE', [quotationRequestId]);
    return { req, qr: qr! };
  }

  /** Finds the vendor's own quotation (404 otherwise) and locks request, quotation request, quotation. */
  private async lockOwn(tx: Tx, viewer: Viewer, quotationId: string): Promise<{ req: RequestRow; qr: QuotationRequestRow; q: QuotationRow }> {
    const found = await tx.one<{ quotation_request_id: string }>('SELECT quotation_request_id FROM quotations WHERE id = $1 AND vendor_id = $2', [
      quotationId,
      viewer.vendorId,
    ]);
    if (!found || !viewer.vendorId) throw AppError.notFound('Quotation');
    const { req, qr } = await this.lockRequestOf(tx, viewer, found.quotation_request_id);
    const q = await tx.one<QuotationRow>('SELECT * FROM quotations WHERE id = $1 FOR UPDATE', [quotationId]);
    return { req, qr, q: q! };
  }

  /** Quotations are taken until the deadline, and only while the request has not been decided. */
  private assertWindowOpen(req: RequestRow, qr: QuotationRequestRow): void {
    if (!includes(QUOTING_OPEN, req.status)) throw AppError.conflict('QUOTATION_WINDOW_CLOSED', 'This request is no longer taking quotations.');
    if (includes(['DECLINED', 'EXPIRED', 'CANCELLED'] as const, qr.status)) throw AppError.conflict('QUOTATION_WINDOW_CLOSED', 'This quotation request is closed.');
    if (qr.respond_by.getTime() < Date.now()) throw AppError.conflict('QUOTATION_WINDOW_CLOSED', 'The time to respond to this quotation request has passed.');
  }

  private async assertStillValid(tx: Tx, validUntil: string): Promise<void> {
    if (validUntil < (await orgToday(tx))) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [
        { field: 'valid_until', code: 'IN_THE_PAST', message: 'The quotation must be valid today or later.' },
      ]);
    }
  }

  // -- Quotations -----------------------------------------------------------------------------------

  get(auth: AuthContext, id: string): Promise<Quotation> {
    return this.db.tx(auth, async (tx) => this.reader.quotation(tx, await this.reader.viewer(tx, auth), id));
  }

  /** A new DRAFT for the vendor's own open quotation request. One live quotation per request. */
  create(auth: AuthContext, input: z.infer<typeof CreateQuotationBody>): Promise<Quotation> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const { req, qr } = await this.lockRequestOf(tx, viewer, input.quotation_request_id);
      this.assertWindowOpen(req, qr);
      const live = await tx.one(`SELECT 1 FROM quotations WHERE quotation_request_id = $1 AND status IN ('DRAFT','SUBMITTED','RECOMMENDED') LIMIT 1`, [qr.id]);
      if (live) throw AppError.conflict('QUOTATION_ALREADY_EXISTS', 'You already have a quotation for this request. Edit the draft, or revise the submitted one.');
      await this.assertStillValid(tx, input.valid_until);

      const computed = computeQuotation(input.items, input.discount_amount ?? 0);
      const id = await this.insert(tx, auth, req, qr, computed, {
        estimated_days: input.estimated_days,
        warranty_days: input.warranty_days ?? null,
        valid_until: input.valid_until,
        notes: input.notes,
      });
      return this.reader.quotation(tx, viewer, id);
    });
  }

  private async insert(
    tx: Tx,
    auth: AuthContext,
    req: RequestRow,
    qr: QuotationRequestRow,
    computed: ComputedQuotation,
    terms: { estimated_days: number; warranty_days: number | null; valid_until: string; notes: string | null },
    action = 'quotation.created',
  ): Promise<string> {
    const id = uuidv7();
    const quotationNo = await nextReference(tx, 'QT');
    const next = await tx.one<{ revision: number }>('SELECT COALESCE(max(revision), 0) + 1 AS revision FROM quotations WHERE quotation_request_id = $1', [qr.id]);
    await tx.exec(
      `INSERT INTO quotations (id, organization_id, quotation_no, quotation_request_id, maintenance_request_id, vendor_id, revision, status,
                               material_amount, labour_amount, other_amount, discount_amount, tax_amount, total_amount, currency,
                               estimated_days, warranty_days, valid_until, notes)
       VALUES ($1, app_org(), $2, $3, $4, $5, $6, 'DRAFT', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        id, quotationNo, qr.id, req.id, qr.vendor_id, next!.revision, computed.material_amount, computed.labour_amount, computed.other_amount,
        computed.discount_amount, computed.tax_amount, computed.total_amount, req.currency, terms.estimated_days, terms.warranty_days,
        terms.valid_until, terms.notes,
      ],
    );
    await this.insertItems(tx, id, computed);
    await this.audit.record(tx, auth, {
      action,
      resourceType: 'QUOTATION',
      resourceId: id,
      resourceRef: quotationNo,
      newValue: { status: 'DRAFT', revision: next!.revision, maintenance_request_id: req.id, total_amount: computed.total_amount },
    });
    return id;
  }

  private async insertItems(tx: Tx, quotationId: string, computed: ComputedQuotation): Promise<void> {
    for (const line of computed.lines) {
      await tx.exec(
        `INSERT INTO quotation_items (id, organization_id, quotation_id, line_no, item_type, description, quantity, unit, unit_price_amount, tax_rate_bp, line_total_amount)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [uuidv7(), quotationId, line.line_no, line.item_type, line.description, line.quantity, line.unit, line.unit_price_amount, line.tax_rate_bp, line.line_total_amount],
      );
    }
  }

  private itemsOf(tx: Tx, quotationId: string): Promise<ItemInput[]> {
    return tx.query<ItemInput>(
      'SELECT item_type, description, quantity, unit, unit_price_amount, tax_rate_bp FROM quotation_items WHERE quotation_id = $1 ORDER BY line_no',
      [quotationId],
    );
  }

  /** Edits a DRAFT. The amounts are recomputed from the items every time. */
  update(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof UpdateQuotationBody>): Promise<Quotation> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const { q } = await this.lockOwn(tx, viewer, id);
      assertVersion(q.version, ifMatchVersion(ifMatch));
      if (q.status !== 'DRAFT') throw AppError.invalidTransition('QUOTATION', q.status, 'edit');
      if (input.valid_until) await this.assertStillValid(tx, input.valid_until);

      const computed = computeQuotation(input.items ?? (await this.itemsOf(tx, id)), input.discount_amount ?? q.discount_amount);
      await tx.exec(
        `UPDATE quotations SET material_amount = $2, labour_amount = $3, other_amount = $4, discount_amount = $5, tax_amount = $6, total_amount = $7,
                               estimated_days = $8, warranty_days = $9, valid_until = $10, notes = $11, version = version + 1
         WHERE id = $1`,
        [
          id, computed.material_amount, computed.labour_amount, computed.other_amount, computed.discount_amount, computed.tax_amount, computed.total_amount,
          input.estimated_days ?? q.estimated_days,
          input.warranty_days === undefined ? q.warranty_days : input.warranty_days,
          input.valid_until ?? q.valid_until,
          input.notes === undefined ? q.notes : input.notes,
        ],
      );
      if (input.items) {
        await tx.exec('DELETE FROM quotation_items WHERE quotation_id = $1', [id]);
        await this.insertItems(tx, id, computed);
      }
      await this.audit.record(tx, auth, {
        action: 'quotation.updated',
        resourceType: 'QUOTATION',
        resourceId: id,
        resourceRef: q.quotation_no,
        oldValue: { total_amount: q.total_amount, estimated_days: q.estimated_days, warranty_days: q.warranty_days, valid_until: q.valid_until },
        newValue: {
          total_amount: computed.total_amount,
          estimated_days: input.estimated_days ?? q.estimated_days,
          warranty_days: input.warranty_days === undefined ? q.warranty_days : input.warranty_days,
          valid_until: input.valid_until ?? q.valid_until,
        },
      });
      return this.reader.quotation(tx, viewer, id);
    });
  }

  /**
   * DRAFT to SUBMITTED. Refused after the deadline or once the request has been decided. The
   * vendor's earlier submitted revision is superseded, and the first quotation to arrive moves the
   * request to QUOTATION_RECEIVED.
   */
  submit(auth: AuthContext, id: string, ifMatch: string | undefined): Promise<Quotation> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const { req, qr, q } = await this.lockOwn(tx, viewer, id);
      assertVersion(q.version, ifMatchVersion(ifMatch));
      if (q.status !== 'DRAFT') throw AppError.invalidTransition('QUOTATION', q.status, 'submit');
      this.assertWindowOpen(req, qr);
      await this.assertStillValid(tx, q.valid_until);

      const earlier = await tx.query<QuotationRow>(
        `SELECT * FROM quotations WHERE quotation_request_id = $1 AND status IN ('SUBMITTED','RECOMMENDED') AND id <> $2 FOR UPDATE`,
        [qr.id, id],
      );
      // A quotation that is with the owner for a decision cannot be swapped underneath them.
      if (earlier.some((e) => e.status === 'RECOMMENDED')) {
        throw AppError.conflict('QUOTATION_WINDOW_CLOSED', 'Your current quotation is with the owner for a decision and cannot be replaced now.');
      }
      for (const old of earlier) await this.core.moveQuotation(tx, auth, old, 'SUPERSEDED', 'supersede', 'quotation.superseded');
      await this.core.moveQuotation(tx, auth, q, 'SUBMITTED', 'submit', 'quotation.submitted', { set: { submitted_at: new Date() } });
      if (qr.status !== 'QUOTED') await tx.exec(`UPDATE quotation_requests SET status = 'QUOTED', responded_at = now() WHERE id = $1`, [qr.id]);
      if (req.status === 'QUOTATION_REQUIRED') {
        await this.core.moveRequest(tx, auth, req, 'QUOTATION_RECEIVED', 'record a quotation', 'maintenance.quotation_received');
      }

      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'QUOTATION',
        title: `Quotation received for ${req.reference_no}`,
        body: `${earlier.length > 0 ? 'A revised quotation' : 'A quotation'} arrived for "${req.title}". Open the comparison to review it.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
      return this.reader.quotation(tx, viewer, id);
    });
  }

  /** Copies a SUBMITTED quotation into a new DRAFT revision. The old one stays in force until the new one is submitted. */
  revise(auth: AuthContext, id: string): Promise<Quotation> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const { req, qr, q } = await this.lockOwn(tx, viewer, id);
      if (q.status !== 'SUBMITTED') throw AppError.invalidTransition('QUOTATION', q.status, 'revise');
      this.assertWindowOpen(req, qr);
      const draft = await tx.one(`SELECT 1 FROM quotations WHERE quotation_request_id = $1 AND status = 'DRAFT' LIMIT 1`, [qr.id]);
      if (draft) throw AppError.conflict('QUOTATION_ALREADY_EXISTS', 'You already have a draft revision. Edit and submit that one.');

      const computed = computeQuotation(await this.itemsOf(tx, id), q.discount_amount);
      const newId = await this.insert(
        tx,
        auth,
        req,
        qr,
        computed,
        { estimated_days: q.estimated_days, warranty_days: q.warranty_days, valid_until: q.valid_until, notes: q.notes },
        'quotation.revised',
      );
      return this.reader.quotation(tx, viewer, newId);
    });
  }

  /**
   * The vendor takes a submitted quotation back. If it was the one recommended to the owner, the
   * request leaves OWNER_APPROVAL: there is nothing left to decide on.
   */
  withdraw(auth: AuthContext, id: string, ifMatch: string | undefined, reason: string): Promise<Quotation> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const { req, q } = await this.lockOwn(tx, viewer, id);
      assertVersion(q.version, ifMatchVersion(ifMatch));
      if (q.status !== 'SUBMITTED' && q.status !== 'RECOMMENDED') throw AppError.invalidTransition('QUOTATION', q.status, 'withdraw');

      const wasRecommended = q.status === 'RECOMMENDED';
      if (wasRecommended) await this.core.moveQuotation(tx, auth, q, 'SUBMITTED', 'withdraw', 'quotation.recommendation_removed');
      await this.core.moveQuotation(tx, auth, q, 'WITHDRAWN', 'withdraw', 'quotation.withdrawn', {
        reason,
        set: { decided_by: auth.userId, decided_at: new Date(), decision_reason: reason },
      });

      const remaining = (await this.core.lockLiveQuotations(tx, req.id)).length;
      const awaitingOwner = wasRecommended && req.status === 'OWNER_APPROVAL';
      if (awaitingOwner) {
        await this.core.moveRequest(tx, auth, req, 'QUOTATION_REQUIRED', 'withdraw', 'maintenance.recommendation_withdrawn', {
          reason: 'The recommended quotation was withdrawn by the vendor.',
        });
        if (remaining > 0) await this.core.moveRequest(tx, auth, req, 'QUOTATION_RECEIVED', 'record a quotation', 'maintenance.quotation_received');
      } else if (req.status === 'QUOTATION_RECEIVED' && remaining === 0) {
        await this.core.moveRequest(tx, auth, req, 'QUOTATION_REQUIRED', 'withdraw', 'maintenance.quotations_needed', { reason: 'No quotation is left to choose from.' });
      }

      await this.core.notify(tx, auth, {
        userIds: [...(await this.core.managerIds(tx, req)), ...(awaitingOwner ? await this.core.ownerIds(tx) : [])],
        category: 'QUOTATION',
        title: `Quotation withdrawn for ${req.reference_no}`,
        body: `A vendor withdrew the quotation ${q.quotation_no} for "${req.title}".`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
        priority: awaitingOwner ? 'HIGH' : 'NORMAL',
      });
      return this.reader.quotation(tx, viewer, id);
    });
  }

  // -- Dashboard ------------------------------------------------------------------------------------

  dashboard(auth: AuthContext): Promise<VendorDashboard> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const counts = await tx.one<any>(
        `SELECT v.jobs_completed, v.rating_avg,
                (SELECT count(*)::int FROM quotation_requests qr WHERE qr.vendor_id = v.id AND qr.status IN ('SENT','VIEWED')) AS open_requests,
                (SELECT count(*)::int FROM quotations q WHERE q.vendor_id = v.id AND q.status IN ('SUBMITTED','RECOMMENDED')) AS submitted,
                (SELECT count(*)::int FROM work_orders wo WHERE wo.vendor_id = v.id
                   AND wo.status IN ('ISSUED','ACCEPTED','SCHEDULED','IN_PROGRESS','ON_HOLD','COMPLETED','REWORK')) AS active
         FROM vendors v WHERE v.id = $1`,
        [viewer.vendorId],
      );
      const quotationRequests = await this.reader.vendorRequests(
        tx,
        viewer,
        [`qr.status IN ('SENT','VIEWED','QUOTED')`, `mr.status IN ('QUOTATION_REQUIRED','QUOTATION_RECEIVED','OWNER_APPROVAL')`],
        [],
      );
      const workOrders = await this.reader.workOrders(tx, viewer, [`wo.status IN ('ISSUED','ACCEPTED','SCHEDULED','IN_PROGRESS','ON_HOLD','COMPLETED','REWORK')`], []);
      return {
        open_quotation_requests_count: counts?.open_requests ?? 0,
        quotations_submitted_count: counts?.submitted ?? 0,
        active_work_orders_count: counts?.active ?? 0,
        completed_jobs_count: counts?.jobs_completed ?? 0,
        rating_avg: counts?.rating_avg ?? null,
        quotation_requests: quotationRequests,
        work_orders: workOrders,
      };
    });
  }
}
