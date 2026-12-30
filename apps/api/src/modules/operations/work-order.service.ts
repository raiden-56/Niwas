import { Injectable } from '@nestjs/common';
import type { WorkOrder } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { AuditService, assertVersion, ifMatchVersion, orgSettings, rupees } from '../../shared/kernel.js';
import { z, zOptionalText, zPositiveMoney, zText, zUuid } from '../../shared/validation.js';
import { includes, zDateTime, type QuotationRow, type RequestRow, type Viewer, type WorkOrderRow } from './ops.common.js';
import { OpsCore } from './ops.core.js';
import { OpsReader } from './ops.reader.js';

export const AcceptBody = z.object({ scheduled_start_at: zDateTime.optional() });
export const ScheduleBody = z.object({ scheduled_start_at: zDateTime });
// The lists may be empty: whether evidence is needed depends on what the request already holds.
export const StartBody = z.object({ before_file_ids: z.array(zUuid).max(10).optional() });
export const CompleteBody = z.object({ after_file_ids: z.array(zUuid).max(10).optional(), completion_note: zText(2000, 3) });
export const VariationBody = z.object({ amount: zPositiveMoney, reason: zText(500, 3) });
export const VariationDecisionBody = z.object({ note: zOptionalText(500) });
export const VendorPaymentBody = z.object({
  amount: zPositiveMoney,
  mode: z.enum(['CASH', 'BANK_TRANSFER', 'CHEQUE', 'UPI']),
  // A transaction or cheque reference. Never an account or card number.
  reference: zOptionalText(100),
});

/**
 * A visit is planned for now or later. "Now" is a real answer (the vendor is at the door), so a
 * time within the last hour is accepted; anything older is a mistake.
 */
function assertFuture(when: Date): void {
  if (when.getTime() < Date.now() - 3_600_000) {
    throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [
      { field: 'scheduled_start_at', code: 'IN_THE_PAST', message: 'Choose the present time or a time in the future.' },
    ]);
  }
}

/**
 * The life of a work order. A work order and its maintenance request always move in the same
 * transaction, with the request locked first.
 */
@Injectable()
export class WorkOrderService {
  constructor(
    private readonly db: Db,
    private readonly reader: OpsReader,
    private readonly core: OpsCore,
    private readonly audit: AuditService,
  ) {}

  /** Scope check (404), locks, optional version check, the change, then the work order as the caller sees it. */
  private change(
    auth: AuthContext,
    id: string,
    ifMatch: string | undefined,
    fn: (tx: Tx, viewer: Viewer, req: RequestRow, wo: WorkOrderRow) => Promise<void>,
  ): Promise<WorkOrder> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const params: unknown[] = [id];
      const found = await tx.one<{ maintenance_request_id: string }>(
        `SELECT wo.maintenance_request_id FROM work_orders wo JOIN maintenance_requests mr ON mr.id = wo.maintenance_request_id
         WHERE wo.id = $1 AND ${this.reader.workOrderScope(viewer, params)}`,
        params,
      );
      if (!found) throw AppError.notFound('Work order');
      const req = await this.core.lockRequest(tx, found.maintenance_request_id);
      const wo = await this.core.lockWorkOrder(tx, id);
      assertVersion(wo.version, ifMatchVersion(ifMatch));
      await fn(tx, viewer, req, wo);
      return this.reader.workOrder(tx, viewer, id);
    });
  }

  // -- The vendor answers ---------------------------------------------------------------------------

  accept(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof AcceptBody>): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req, wo) => {
      if (input.scheduled_start_at) assertFuture(input.scheduled_start_at);
      await this.core.moveWorkOrder(tx, auth, wo, 'ACCEPTED', 'accept', 'work_order.accepted', { set: { accepted_at: new Date() } });
      if (input.scheduled_start_at) {
        await this.core.moveWorkOrder(tx, auth, wo, 'SCHEDULED', 'schedule', 'work_order.scheduled', { set: { scheduled_start_at: input.scheduled_start_at } });
      }
      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'MAINTENANCE',
        title: `Work order ${wo.work_order_no} accepted`,
        body: `The vendor accepted the work for "${req.title}" (${req.reference_no}).`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
      });
      if (input.scheduled_start_at) await this.tellTenantOfVisit(tx, auth, req);
    });
  }

  schedule(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof ScheduleBody>): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req, wo) => {
      assertFuture(input.scheduled_start_at);
      if (wo.status === 'SCHEDULED') {
        // A new time for a visit that was already scheduled: no change of status.
        await this.core.updateWorkOrder(tx, auth, wo, { scheduled_start_at: input.scheduled_start_at }, 'work_order.rescheduled');
      } else {
        await this.core.moveWorkOrder(tx, auth, wo, 'SCHEDULED', 'schedule', 'work_order.scheduled', { set: { scheduled_start_at: input.scheduled_start_at } });
      }
      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'MAINTENANCE',
        title: `Visit scheduled for ${req.reference_no}`,
        body: `The vendor scheduled the work for "${req.title}".`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
      });
      await this.tellTenantOfVisit(tx, auth, req);
    });
  }

  private async tellTenantOfVisit(tx: Tx, auth: AuthContext, req: RequestRow): Promise<void> {
    await this.core.notify(tx, auth, {
      userIds: [await this.core.tenantOrRaiser(tx, req)],
      category: 'MAINTENANCE',
      title: 'A visit has been scheduled',
      body: `The vendor has scheduled a visit for "${req.title}" (${req.reference_no}).`,
      entityType: 'MAINTENANCE_REQUEST',
      entityId: req.id,
    });
  }

  /**
   * The vendor turns the work order down. If it came from an approved quotation, that approval is
   * undone: the quotation is withdrawn, the ones passed over are back in the running, and the
   * request returns to QUOTATION_RECEIVED for a new decision by a person. A direct assignment
   * simply loses its vendor and stays ASSIGNED.
   */
  decline(auth: AuthContext, id: string, ifMatch: string | undefined, reason: string): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req, wo) => {
      await this.core.moveWorkOrder(tx, auth, wo, 'DECLINED', 'decline', 'work_order.declined', { reason, set: { decline_reason: reason } });
      const cleared = { assigned_vendor_id: null, approved_cost_amount: null, approved_by: null, approved_at: null };

      if (wo.quotation_id) {
        const approved = await tx.one<QuotationRow>('SELECT * FROM quotations WHERE id = $1 FOR UPDATE', [wo.quotation_id]);
        if (approved?.status === 'APPROVED') {
          await this.core.moveQuotation(tx, auth, approved, 'WITHDRAWN', 'withdraw', 'quotation.withdrawn', { reason: `Work order declined: ${reason}` });
        }
        const passedOver = await tx.query<QuotationRow>(
          `SELECT * FROM quotations WHERE maintenance_request_id = $1 AND status = 'NOT_SELECTED' ORDER BY submitted_at, quotation_no FOR UPDATE`,
          [req.id],
        );
        for (const quotation of passedOver) {
          await this.core.moveQuotation(tx, auth, quotation, 'SUBMITTED', 'reopen', 'quotation.reopened', { set: { decided_by: null, decided_at: null } });
        }
        if (req.status === 'APPROVED') {
          await this.core.moveRequest(tx, auth, req, 'QUOTATION_RECEIVED', 'reopen', 'maintenance.work_order_declined', {
            reason,
            set: { ...cleared, approved_quotation_id: null },
          });
          if (passedOver.length === 0) {
            await this.core.moveRequest(tx, auth, req, 'QUOTATION_REQUIRED', 'reopen', 'maintenance.quotations_needed', { reason: 'No quotation is left to choose from.' });
          }
        }
      } else {
        await this.core.updateRequest(tx, auth, req, cleared, 'maintenance.work_order_declined', reason);
      }

      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'MAINTENANCE',
        title: `Work order ${wo.work_order_no} declined`,
        body: `The vendor declined the work for "${req.title}" (${req.reference_no}): ${reason}`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
        priority: 'HIGH',
      });
    });
  }

  // -- Doing the work -----------------------------------------------------------------------------

  start(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof StartBody>): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, (tx, _viewer, req, wo) => this.startWork(tx, auth, req, wo, input.before_file_ids ?? []));
  }

  complete(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof CompleteBody>): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, (tx, _viewer, req, wo) => this.completeWork(tx, auth, req, wo, input.after_file_ids ?? [], input.completion_note));
  }

  /**
   * Work begins. Used by the vendor, and by staff acting for the vendor through the maintenance
   * request. With no work order the organization does the job itself.
   * The state is checked before the evidence, so a wrong state is 409 and a missing photo 422.
   */
  async startWork(tx: Tx, auth: AuthContext, req: RequestRow, wo: WorkOrderRow | null, fileIds: string[]): Promise<void> {
    if (wo && !includes(['ACCEPTED', 'SCHEDULED', 'REWORK'] as const, wo.status)) throw AppError.invalidTransition('WORK_ORDER', wo.status, 'start');
    const resuming = wo?.status === 'REWORK';
    const expected: readonly string[] = resuming ? ['WORK_IN_PROGRESS'] : wo ? ['ASSIGNED', 'APPROVED'] : ['ASSIGNED'];
    if (!expected.includes(req.status)) throw AppError.invalidTransition('MAINTENANCE', req.status, 'start work');

    await this.core.attach(tx, auth, req.id, fileIds, 'BEFORE', { image: true });
    const evidence = await tx.one(
      `SELECT 1 FROM maintenance_attachments a JOIN files f ON f.id = a.file_id
       WHERE a.maintenance_request_id = $1 AND a.stage = 'BEFORE' AND f.kind = 'IMAGE' AND f.status = 'CLEAN' LIMIT 1`,
      [req.id],
    );
    if (!evidence) throw AppError.unprocessable('EVIDENCE_REQUIRED', 'Add at least one photo taken before the work starts.');

    const now = new Date();
    if (wo) await this.core.moveWorkOrder(tx, auth, wo, 'IN_PROGRESS', 'start', 'work_order.started', { set: { started_at: wo.started_at ?? now } });
    if (req.status !== 'WORK_IN_PROGRESS') await this.core.moveRequest(tx, auth, req, 'WORK_IN_PROGRESS', 'start work', 'maintenance.work_started');

    await this.core.notify(tx, auth, {
      userIds: [...(await this.core.managerIds(tx, req)), await this.core.tenantOrRaiser(tx, req)],
      category: 'MAINTENANCE',
      title: resuming ? 'Work has resumed' : 'Work has started',
      body: `Work on "${req.title}" (${req.reference_no}) is in progress.`,
      entityType: 'MAINTENANCE_REQUEST',
      entityId: req.id,
    });
  }

  /** Work is finished: at least one new photo of the result and a note. The tenant is asked to confirm. */
  async completeWork(tx: Tx, auth: AuthContext, req: RequestRow, wo: WorkOrderRow | null, fileIds: string[], note: string): Promise<void> {
    if (wo && wo.status !== 'IN_PROGRESS') throw AppError.invalidTransition('WORK_ORDER', wo.status, 'complete');
    if (req.status !== 'WORK_IN_PROGRESS') throw AppError.invalidTransition('MAINTENANCE', req.status, 'complete');

    const added = await this.core.attach(tx, auth, req.id, fileIds, 'AFTER', { image: true });
    if (added === 0) throw AppError.unprocessable('EVIDENCE_REQUIRED', 'Add at least one new photo of the finished work.');

    const now = new Date();
    if (wo) await this.core.moveWorkOrder(tx, auth, wo, 'COMPLETED', 'complete', 'work_order.completed', { set: { completed_at: now, completion_note: note } });
    await this.core.moveRequest(tx, auth, req, 'COMPLETED', 'complete', 'maintenance.completed', { reason: note, set: { completed_at: now } });

    await this.core.notify(tx, auth, {
      userIds: [await this.core.tenantOrRaiser(tx, req)],
      category: 'MAINTENANCE',
      title: 'Please confirm the work',
      body: `The work for "${req.title}" (${req.reference_no}) is reported as finished. Confirm it, or reopen it if something is not right.`,
      entityType: 'MAINTENANCE_REQUEST',
      entityId: req.id,
      priority: 'HIGH',
    });
    await this.core.notify(tx, auth, {
      userIds: await this.core.managerIds(tx, req),
      category: 'MAINTENANCE',
      title: `Work completed for ${req.reference_no}`,
      body: `"${req.title}" is waiting to be confirmed.`,
      entityType: 'MAINTENANCE_REQUEST',
      entityId: req.id,
    });
  }

  // -- Variations ---------------------------------------------------------------------------------

  requestVariation(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof VariationBody>): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req, wo) => {
      if (wo.status !== 'IN_PROGRESS' && wo.status !== 'ON_HOLD') throw AppError.invalidTransition('WORK_ORDER', wo.status, 'request a variation');
      const variationId = uuidv7();
      await tx.exec(
        `INSERT INTO work_order_variations (id, organization_id, work_order_id, amount, reason, status, requested_by)
         VALUES ($1, app_org(), $2, $3, $4, 'REQUESTED', $5)`,
        [variationId, wo.id, input.amount, input.reason, auth.userId],
      );
      await this.core.updateWorkOrder(tx, auth, wo, {}, 'work_order.variation_requested', {
        reason: input.reason,
        note: { variation_id: variationId, amount: input.amount, status: 'REQUESTED' },
      });
      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'MAINTENANCE',
        title: `Variation requested on ${wo.work_order_no}`,
        body: `The vendor asks for ${rupees(input.amount)} more for "${req.title}": ${input.reason}`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
        priority: 'HIGH',
      });
    });
  }

  /**
   * Approves or rejects a variation. Approval adds to the work order's variation amount. A property
   * manager may approve only while approved + variations stays within the manager's limit; above
   * that an owner or administrator decides.
   */
  decideVariation(auth: AuthContext, id: string, variationId: string, ifMatch: string | undefined, approve: boolean, note: string | null): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, async (tx, viewer, req, wo) => {
      const variation = await tx.one<{ id: string; amount: number; status: string }>(
        'SELECT id, amount, status FROM work_order_variations WHERE id = $1 AND work_order_id = $2 FOR UPDATE',
        [variationId, wo.id],
      );
      if (!variation) throw AppError.notFound('Variation');
      if (variation.status !== 'REQUESTED') throw AppError.conflict('VARIATION_ALREADY_DECIDED', 'This variation has already been decided.');
      if (includes(['DECLINED', 'CANCELLED', 'CLOSED'] as const, wo.status)) throw AppError.invalidTransition('WORK_ORDER', wo.status, 'decide a variation');

      if (approve && !viewer.owner) {
        const settings = await orgSettings(tx);
        if (wo.approved_amount + wo.variation_amount + variation.amount > settings.manager_approval_limit_amount) {
          throw new AppError(403, 'APPROVAL_LIMIT_EXCEEDED', `With this variation the work order would exceed ${rupees(settings.manager_approval_limit_amount)}. An owner has to approve it.`);
        }
      }

      const status = approve ? 'APPROVED' : 'REJECTED';
      await tx.exec('UPDATE work_order_variations SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1', [
        variation.id,
        status,
        auth.userId,
        note,
      ]);
      await this.core.updateWorkOrder(
        tx,
        auth,
        wo,
        approve ? { variation_amount: wo.variation_amount + variation.amount } : {},
        approve ? 'work_order.variation_approved' : 'work_order.variation_rejected',
        { reason: note, note: { variation_id: variation.id, amount: variation.amount, status } },
      );
      // The request's approved cost follows its work order.
      if (approve) await this.core.updateRequest(tx, auth, req, { approved_cost_amount: wo.approved_amount + wo.variation_amount }, 'maintenance.cost_changed', note);

      await this.core.notify(tx, auth, {
        userIds: [await this.core.vendorUserId(tx, wo.vendor_id)],
        category: 'MAINTENANCE',
        title: approve ? 'Variation approved' : 'Variation not approved',
        body: `Your request for ${rupees(variation.amount)} more on ${wo.work_order_no} was ${approve ? 'approved' : 'not approved'}.`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
      });
    });
  }

  // -- Paying the vendor ----------------------------------------------------------------------------

  /** Records money paid to the vendor outside the platform. Never more than the job cost. */
  recordPayment(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof VendorPaymentBody>): Promise<WorkOrder> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, _req, wo) => {
      if (wo.status !== 'VERIFIED' && wo.status !== 'CLOSED') throw AppError.invalidTransition('WORK_ORDER', wo.status, 'record a payment');
      const payable = wo.actual_amount ?? wo.approved_amount + wo.variation_amount;
      const paid = wo.paid_amount + input.amount;
      if (paid > payable) {
        throw AppError.unprocessable('PAYMENT_EXCEEDS_AMOUNT', `Only ${rupees(payable - wo.paid_amount)} is still payable on this work order.`);
      }
      await this.core.updateWorkOrder(
        tx,
        auth,
        wo,
        { paid_amount: paid, payment_status: paid === payable ? 'PAID' : 'PARTIALLY_PAID', payment_mode: input.mode, payment_reference: input.reference },
        'work_order.payment_recorded',
        { note: { amount: input.amount } },
      );
      // The expense booked at closing is settled once the vendor has been paid in full.
      if (paid === payable) {
        const expense = await tx.one<{ id: string; expense_no: string }>(
          `UPDATE expenses SET status = 'PAID', payment_mode = $2, payment_reference = $3, updated_by = $4, version = version + 1
           WHERE work_order_id = $1 AND status = 'APPROVED' RETURNING id, expense_no`,
          [wo.id, input.mode, input.reference, auth.userId],
        );
        if (expense) {
          await this.audit.record(tx, auth, {
            action: 'expense.paid',
            resourceType: 'EXPENSE',
            resourceId: expense.id,
            resourceRef: expense.expense_no,
            oldValue: { status: 'APPROVED' },
            newValue: { status: 'PAID', payment_mode: input.mode },
          });
        }
      }
      await this.core.notify(tx, auth, {
        userIds: [await this.core.vendorUserId(tx, wo.vendor_id)],
        category: 'MAINTENANCE',
        title: 'Payment recorded',
        body: `A payment of ${rupees(input.amount)} was recorded for ${wo.work_order_no}.`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
      });
    });
  }
}
