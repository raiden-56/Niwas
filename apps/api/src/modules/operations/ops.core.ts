import { Injectable } from '@nestjs/common';
import type { AttachmentStage, MaintenanceStatus, QuotationStatus, WorkOrderStatus } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { AuditService, Notifier, nextReference, type Actor, type NotifyInput } from '../../shared/kernel.js';
import { pick, setClause } from '../../shared/sql.js';
import { FilesService } from '../files/files.module.js';
import {
  MAINTENANCE_TRANSITIONS,
  QUOTATION_TRANSITIONS,
  WORK_ORDER_TRANSITIONS,
  actorUserId,
  respondBy,
  type QuotationRow,
  type RequestRow,
  type WorkOrderRow,
} from './ops.common.js';

/** Columns a state change may write. Fixed in code; request data never names a column. */
const REQUEST_COLUMNS = [
  'priority', 'category', 'title', 'description', 'location_note', 'assigned_manager_user_id', 'assigned_vendor_id',
  'requires_quotation', 'is_emergency', 'estimated_cost_amount', 'approved_cost_amount', 'actual_cost_amount',
  'approved_quotation_id', 'approved_by', 'approved_at', 'sla_resolve_due_at', 'sla_breached', 'rejection_count',
  'completed_at', 'verified_at', 'verified_by', 'closed_at', 'tenant_rating', 'cancel_reason',
] as const;
const WORK_ORDER_COLUMNS = [
  'accepted_at', 'decline_reason', 'scheduled_start_at', 'started_at', 'completed_at', 'completion_note', 'verified_at',
  'closed_at', 'warranty_until', 'variation_amount', 'actual_amount', 'vendor_invoice_no', 'vendor_invoice_file_id',
  'payment_status', 'paid_amount', 'payment_mode', 'payment_reference',
] as const;
const QUOTATION_COLUMNS = ['submitted_at', 'recommended_by', 'recommendation_note', 'decided_by', 'decided_at', 'decision_reason'] as const;

type RequestSet = Partial<Record<(typeof REQUEST_COLUMNS)[number], unknown>>;
type WorkOrderSet = Partial<Record<(typeof WORK_ORDER_COLUMNS)[number], unknown>>;
type QuotationSet = Partial<Record<(typeof QUOTATION_COLUMNS)[number], unknown>>;

interface MoveOptions<S> {
  /** Kept in the audit entry, and in the status history for requests. */
  reason?: string | null;
  /** Other columns written with the new status. */
  set?: S;
}

/**
 * The steps every state change shares: check the move against the state machine, write the row
 * with a new version, keep the status history and the audit entry. Callers hold the row lock
 * (`lock...` below) and pass the locked row, which is updated in place.
 */
@Injectable()
export class OpsCore {
  constructor(
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
    private readonly files: FilesService,
  ) {}

  // -- Locks. Always in this order: request, work order, quotation request, quotation. ----------------

  async lockRequest(tx: Tx, id: string): Promise<RequestRow> {
    const row = await tx.one<RequestRow>('SELECT * FROM maintenance_requests WHERE id = $1 FOR UPDATE', [id]);
    if (!row) throw AppError.notFound('Maintenance request');
    return row;
  }

  async lockWorkOrder(tx: Tx, id: string): Promise<WorkOrderRow> {
    const row = await tx.one<WorkOrderRow>('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [id]);
    if (!row) throw AppError.notFound('Work order');
    return row;
  }

  /** The work order in force for a request: the latest one that was not declined or cancelled. */
  async lockLiveWorkOrder(tx: Tx, requestId: string): Promise<WorkOrderRow | null> {
    return tx.one<WorkOrderRow>(
      `SELECT * FROM work_orders WHERE maintenance_request_id = $1 AND status NOT IN ('DECLINED','CANCELLED')
       ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [requestId],
    );
  }

  /** Quotations still in the running for a request, in order of arrival. */
  async lockLiveQuotations(tx: Tx, requestId: string): Promise<QuotationRow[]> {
    return tx.query<QuotationRow>(
      `SELECT * FROM quotations WHERE maintenance_request_id = $1 AND status IN ('SUBMITTED','RECOMMENDED')
       ORDER BY submitted_at, quotation_no FOR UPDATE`,
      [requestId],
    );
  }

  // -- Maintenance requests -----------------------------------------------------------------------

  async moveRequest(tx: Tx, actor: Actor, req: RequestRow, to: MaintenanceStatus, verb: string, action: string, opts: MoveOptions<RequestSet> = {}): Promise<void> {
    const from = req.status;
    if (!MAINTENANCE_TRANSITIONS[from].includes(to)) throw AppError.invalidTransition('MAINTENANCE', from, verb);
    const params: unknown[] = [];
    const { sets, changed } = setClause(opts.set ?? {}, REQUEST_COLUMNS, params);
    params.push(to, actorUserId(actor), req.id);
    const n = params.length;
    await tx.exec(
      `UPDATE maintenance_requests SET ${[...sets, `status = $${n - 2}`, `updated_by = COALESCE($${n - 1}, updated_by)`, 'version = version + 1'].join(', ')}
       WHERE id = $${n}`,
      params,
    );
    // clock_timestamp(): two moves in one transaction must keep their order in the history.
    await tx.exec(
      `INSERT INTO maintenance_status_history (id, organization_id, maintenance_request_id, from_status, to_status, actor_user_id, reason, occurred_at)
       VALUES ($1, app_org(), $2, $3, $4, $5, $6, clock_timestamp())`,
      [uuidv7(), req.id, from, to, actorUserId(actor), opts.reason ?? null],
    );
    await this.audit.record(tx, actor, {
      action,
      resourceType: 'MAINTENANCE_REQUEST',
      resourceId: req.id,
      resourceRef: req.reference_no,
      oldValue: { status: from, ...pick(req as unknown as Record<string, unknown>, Object.keys(changed)) },
      newValue: { status: to, ...changed },
      reason: opts.reason ?? null,
    });
    Object.assign(req, changed, { status: to, version: req.version + 1 });
  }

  /** A change to a request that leaves its status alone. Still a new version and an audit entry. */
  async updateRequest(tx: Tx, actor: Actor, req: RequestRow, set: RequestSet, action: string, reason?: string | null): Promise<void> {
    const params: unknown[] = [];
    const { sets, changed } = setClause(set, REQUEST_COLUMNS, params);
    params.push(actorUserId(actor), req.id);
    const n = params.length;
    await tx.exec(
      `UPDATE maintenance_requests SET ${[...sets, `updated_by = COALESCE($${n - 1}, updated_by)`, 'version = version + 1'].join(', ')} WHERE id = $${n}`,
      params,
    );
    await this.audit.record(tx, actor, {
      action,
      resourceType: 'MAINTENANCE_REQUEST',
      resourceId: req.id,
      resourceRef: req.reference_no,
      oldValue: pick(req as unknown as Record<string, unknown>, Object.keys(changed)),
      newValue: changed,
      reason: reason ?? null,
    });
    Object.assign(req, changed, { version: req.version + 1 });
  }

  /** The first history row of a request. */
  async recordCreated(tx: Tx, actor: AuthContext, requestId: string): Promise<void> {
    await tx.exec(
      `INSERT INTO maintenance_status_history (id, organization_id, maintenance_request_id, from_status, to_status, actor_user_id, occurred_at)
       VALUES ($1, app_org(), $2, NULL, 'CREATED', $3, clock_timestamp())`,
      [uuidv7(), requestId, actor.userId],
    );
  }

  // -- Work orders ----------------------------------------------------------------------------------

  async moveWorkOrder(tx: Tx, actor: Actor, wo: WorkOrderRow, to: WorkOrderStatus, verb: string, action: string, opts: MoveOptions<WorkOrderSet> = {}): Promise<void> {
    const from = wo.status;
    if (!WORK_ORDER_TRANSITIONS[from].includes(to)) throw AppError.invalidTransition('WORK_ORDER', from, verb);
    const params: unknown[] = [];
    const { sets, changed } = setClause(opts.set ?? {}, WORK_ORDER_COLUMNS, params);
    params.push(to, actorUserId(actor), wo.id);
    const n = params.length;
    await tx.exec(
      `UPDATE work_orders SET ${[...sets, `status = $${n - 2}`, `updated_by = COALESCE($${n - 1}, updated_by)`, 'version = version + 1'].join(', ')}
       WHERE id = $${n}`,
      params,
    );
    await this.audit.record(tx, actor, {
      action,
      resourceType: 'WORK_ORDER',
      resourceId: wo.id,
      resourceRef: wo.work_order_no,
      oldValue: { status: from, ...pick(wo as unknown as Record<string, unknown>, Object.keys(changed)) },
      newValue: { status: to, ...changed },
      reason: opts.reason ?? null,
    });
    Object.assign(wo, changed, { status: to, version: wo.version + 1 });
  }

  async updateWorkOrder(tx: Tx, actor: Actor, wo: WorkOrderRow, set: WorkOrderSet, action: string, detail: { reason?: string | null; note?: Record<string, unknown> } = {}): Promise<void> {
    const params: unknown[] = [];
    const { sets, changed } = setClause(set, WORK_ORDER_COLUMNS, params);
    params.push(actorUserId(actor), wo.id);
    const n = params.length;
    await tx.exec(
      `UPDATE work_orders SET ${[...sets, `updated_by = COALESCE($${n - 1}, updated_by)`, 'version = version + 1'].join(', ')} WHERE id = $${n}`,
      params,
    );
    await this.audit.record(tx, actor, {
      action,
      resourceType: 'WORK_ORDER',
      resourceId: wo.id,
      resourceRef: wo.work_order_no,
      oldValue: pick(wo as unknown as Record<string, unknown>, Object.keys(changed)),
      newValue: { ...changed, ...(detail.note ?? {}) },
      reason: detail.reason ?? null,
    });
    Object.assign(wo, changed, { version: wo.version + 1 });
  }

  /**
   * Issues a work order to a vendor and tells them. `respond_by` is 24 hours away, 2 for the most
   * urgent priority. The request itself is moved by the caller, in the same transaction.
   */
  async issueWorkOrder(
    tx: Tx,
    actor: AuthContext,
    req: RequestRow,
    input: { vendorId: string; quotationId: string | null; scope: string; amount: number },
  ): Promise<{ id: string; work_order_no: string }> {
    const id = uuidv7();
    const workOrderNo = await nextReference(tx, 'WO');
    const due = respondBy(req.priority);
    await tx.exec(
      `INSERT INTO work_orders (id, organization_id, work_order_no, maintenance_request_id, quotation_id, vendor_id, status, scope,
                                approved_amount, currency, respond_by, created_by, updated_by)
       VALUES ($1, app_org(), $2, $3, $4, $5, 'ISSUED', $6, $7, $8, $9, $10, $10)`,
      [id, workOrderNo, req.id, input.quotationId, input.vendorId, input.scope, input.amount, req.currency, due, actor.userId],
    );
    await this.audit.record(tx, actor, {
      action: 'work_order.issued',
      resourceType: 'WORK_ORDER',
      resourceId: id,
      resourceRef: workOrderNo,
      newValue: {
        status: 'ISSUED',
        maintenance_request_id: req.id,
        vendor_id: input.vendorId,
        quotation_id: input.quotationId,
        approved_amount: input.amount,
        respond_by: due,
      },
    });
    await this.notify(tx, actor, {
      userIds: [await this.notifier.vendorUserId(tx, input.vendorId)],
      category: 'MAINTENANCE',
      title: `Work order ${workOrderNo}`,
      body: `You have a work order for "${req.title}" (${req.reference_no}). Accept or decline it.`,
      entityType: 'WORK_ORDER',
      entityId: id,
      priority: req.priority === 'P1' ? 'HIGH' : 'NORMAL',
    });
    return { id, work_order_no: workOrderNo };
  }

  // -- Quotations -----------------------------------------------------------------------------------

  async moveQuotation(tx: Tx, actor: Actor, q: QuotationRow, to: QuotationStatus, verb: string, action: string, opts: MoveOptions<QuotationSet> = {}): Promise<void> {
    const from = q.status;
    if (!QUOTATION_TRANSITIONS[from].includes(to)) throw AppError.invalidTransition('QUOTATION', from, verb);
    const params: unknown[] = [];
    const { sets, changed } = setClause(opts.set ?? {}, QUOTATION_COLUMNS, params);
    params.push(to, q.id);
    const n = params.length;
    await tx.exec(`UPDATE quotations SET ${[...sets, `status = $${n - 1}`, 'version = version + 1'].join(', ')} WHERE id = $${n}`, params);
    await this.audit.record(tx, actor, {
      action,
      resourceType: 'QUOTATION',
      resourceId: q.id,
      resourceRef: q.quotation_no,
      oldValue: { status: from },
      newValue: { status: to, ...changed },
      reason: opts.reason ?? null,
    });
    Object.assign(q, changed, { status: to, version: q.version + 1 });
  }

  // -- Attachments ----------------------------------------------------------------------------------

  /**
   * Attaches uploaded files to a request at a stage. Each file must be CLEAN and usable by the
   * caller. Returns how many were newly attached; a file already on the request is left as it is.
   */
  async attach(tx: Tx, auth: AuthContext, requestId: string, fileIds: string[], stage: AttachmentStage, opts: { image?: boolean; caption?: string | null } = {}): Promise<number> {
    let added = 0;
    for (const fileId of new Set(fileIds)) {
      await this.files.requireClean(tx, auth, fileId, { image: opts.image });
      added += await tx.exec(
        `INSERT INTO maintenance_attachments (id, organization_id, maintenance_request_id, file_id, stage, uploaded_by, caption)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6)
         ON CONFLICT (maintenance_request_id, file_id) DO NOTHING`,
        [uuidv7(), requestId, fileId, stage, auth.userId, opts.caption ?? null],
      );
    }
    return added;
  }

  // -- People to tell -------------------------------------------------------------------------------

  /** The property's managers (the owners when it has none) and the manager handling the request. */
  async managerIds(tx: Tx, req: Pick<RequestRow, 'property_id' | 'assigned_manager_user_id'>): Promise<string[]> {
    return [...(await this.notifier.managerIds(tx, req.property_id)), ...(req.assigned_manager_user_id ? [req.assigned_manager_user_id] : [])];
  }

  /** The tenant the request belongs to, or whoever raised it when it belongs to no tenant. */
  async tenantOrRaiser(tx: Tx, req: Pick<RequestRow, 'tenant_id' | 'raised_by_user_id'>): Promise<string> {
    return (await this.notifier.tenantUserId(tx, req.tenant_id)) ?? req.raised_by_user_id;
  }

  vendorUserId(tx: Tx, vendorId: string | null): Promise<string | null> {
    return this.notifier.vendorUserId(tx, vendorId);
  }

  ownerIds(tx: Tx): Promise<string[]> {
    return this.notifier.ownerIds(tx);
  }

  /** Notifies everyone listed except the person who did it. */
  async notify(tx: Tx, actor: Actor, input: NotifyInput): Promise<void> {
    const self = actorUserId(actor);
    await this.notifier.notify(tx, { ...input, userIds: input.userIds.filter((id) => id && id !== self) });
  }
}
