import { Injectable } from '@nestjs/common';
import type { MaintenanceAttachment, MaintenanceComment, MaintenanceDetail, MaintenanceRequest, MaintenanceStatus, QuotationComparison } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, assertVersion, ifMatchVersion, nextReference, orgSettings, rupees, type Actor } from '../../shared/kernel.js';
import { RateLimiter } from '../../shared/rate-limit.js';
import { z, zMoney, zOptionalText, zText, zUuid } from '../../shared/validation.js';
import {
  ATTACHMENT_STAGES,
  CATEGORIES,
  COMMENT_VISIBILITIES,
  MAINTENANCE_STATUSES,
  MAINTENANCE_TRANSITIONS,
  PRIORITIES,
  actorUserId,
  includes,
  respondBy,
  zDateTime,
  type QuotationRow,
  type RequestRow,
  type Viewer,
} from './ops.common.js';
import { OpsCore } from './ops.core.js';
import { OpsReader, orgToday } from './ops.reader.js';
import { WorkOrderService } from './work-order.service.js';

export const MaintenanceQuery = z.object({
  status: z.enum(MAINTENANCE_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  property_id: zUuid.optional(),
  open: z.enum(['true', 'false']).optional(),
});
export const CreateMaintenanceBody = z.object({
  property_id: zUuid.optional(),
  unit_id: zUuid.nullish(),
  category: z.enum(CATEGORIES),
  title: zText(200, 3),
  description: zText(4000, 3),
  location_note: zOptionalText(300),
  attachment_file_ids: z.array(zUuid).max(10).optional(),
});
export const UpdateMaintenanceBody = z
  .object({ category: z.enum(CATEGORIES), title: zText(200, 3), description: zText(4000, 3), location_note: zOptionalText(300) })
  .partial();
export const TriageBody = z.object({
  priority: z.enum(PRIORITIES),
  is_emergency: z.boolean().optional(),
  estimated_cost_amount: zMoney.nullish(),
  requires_quotation: z.boolean().optional(),
});
export const AssignBody = z.object({ vendor_id: zUuid.optional(), scope: zText(2000, 3).optional(), amount: zMoney.optional() });
export const QuotationRequestBody = z.object({ vendor_ids: z.array(zUuid).min(1).max(20), scope_note: zOptionalText(2000), respond_by: zDateTime.optional() });
export const SubmitForApprovalBody = z.object({ recommended_quotation_id: zUuid, note: zOptionalText(1000) });
export const ApproveBody = z.object({ quotation_id: zUuid, reason: zOptionalText(1000) });
export const VerifyBody = z.object({ rating: z.number().int().min(1).max(5).optional(), note: zOptionalText(1000) });
// The actual cost is optional here only so that its absence gets its own error code.
export const CloseBody = z.object({ actual_cost_amount: zMoney.nullish(), vendor_invoice_no: zOptionalText(60), vendor_invoice_file_id: zUuid.nullish() });
export const CommentBody = z.object({ body: zText(4000), visibility: z.enum(COMMENT_VISIBILITIES).optional() });
export const AttachmentBody = z.object({ file_id: zUuid, stage: z.enum(ATTACHMENT_STAGES), caption: zOptionalText(200) });

function expectStatus(req: RequestRow, allowed: readonly MaintenanceStatus[], verb: string): void {
  if (!allowed.includes(req.status)) throw AppError.invalidTransition('MAINTENANCE', req.status, verb);
}

function fieldError(field: string, code: string, message: string): AppError {
  return AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [{ field, code, message }]);
}

/**
 * The maintenance workflow. Every change runs in one transaction: scope check, row lock, the move
 * checked against the state machine, status history, audit entry and notifications.
 *
 * Choosing between quotations is always a person's act. Nothing in this class picks a quotation,
 * ranks them, or falls back to the cheapest; where a person picks anything but the lowest total,
 * or goes against the recommendation, a written reason is required.
 */
@Injectable()
export class MaintenanceService {
  constructor(
    private readonly db: Db,
    private readonly reader: OpsReader,
    private readonly core: OpsCore,
    private readonly work: WorkOrderService,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
  ) {}

  /** Scope check (404), lock, optional version check, the change, then the request as the caller sees it. */
  private change(
    auth: AuthContext,
    id: string,
    ifMatch: string | undefined,
    fn: (tx: Tx, viewer: Viewer, req: RequestRow) => Promise<void>,
  ): Promise<MaintenanceDetail> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      await this.reader.assertVisible(tx, viewer, id);
      const req = await this.core.lockRequest(tx, id);
      assertVersion(req.version, ifMatchVersion(ifMatch));
      await fn(tx, viewer, req);
      return this.reader.detail(tx, viewer, id);
    });
  }

  // -- Reading ------------------------------------------------------------------------------------

  list(auth: AuthContext, query: z.infer<typeof MaintenanceQuery>): Promise<MaintenanceRequest[]> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      const params: unknown[] = [];
      const where: string[] = [];
      const add = (column: string, value: unknown) => {
        if (value === undefined) return;
        params.push(value);
        where.push(`${column} = $${params.length}`);
      };
      add('mr.status', query.status);
      add('mr.priority', query.priority);
      add('mr.property_id', query.property_id);
      if (query.open === 'true') where.push(`mr.status NOT IN ('CLOSED','CANCELLED')`);
      return this.reader.requests(tx, viewer, where, params);
    });
  }

  get(auth: AuthContext, id: string): Promise<MaintenanceDetail> {
    return this.db.tx(auth, async (tx) => this.reader.detail(tx, await this.reader.viewer(tx, auth), id));
  }

  comparison(auth: AuthContext, id: string): Promise<QuotationComparison> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      await this.reader.assertVisible(tx, viewer, id);
      return this.reader.comparison(tx, viewer, id, await orgSettings(tx));
    });
  }

  // -- Creating and editing -----------------------------------------------------------------------

  create(auth: AuthContext, input: z.infer<typeof CreateMaintenanceBody>): Promise<MaintenanceDetail> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      let propertyId: string;
      let unitId: string | null = null;
      let leaseId: string | null = null;

      if (viewer.tenantId) {
        // A tenant's request is always about the home they rent; whatever ids they send are ignored.
        const lease = await tx.one<{ id: string; unit_id: string; property_id: string }>(
          `SELECT l.id, l.unit_id, u.property_id
           FROM leases l JOIN units u ON u.id = l.unit_id
           WHERE l.status IN ('ACTIVE','NOTICE_PERIOD')
             AND (l.primary_tenant_id = $1 OR EXISTS (SELECT 1 FROM lease_tenants lt WHERE lt.lease_id = l.id AND lt.tenant_id = $1))
           ORDER BY l.start_date DESC LIMIT 1`,
          [viewer.tenantId],
        );
        if (!lease) throw AppError.unprocessable('NO_ACTIVE_LEASE', 'You need an active lease to raise a maintenance request.');
        this.limiter.hit(`maintenance:create:${auth.userId}`, 10, 24 * 60 * 60_000, 'You can raise at most 10 requests a day. For anything urgent, call your property manager.');
        propertyId = lease.property_id;
        unitId = lease.unit_id;
        leaseId = lease.id;
      } else {
        if (!input.property_id) throw fieldError('property_id', 'REQUIRED', 'Choose the property this request is about.');
        await this.access.assertProperty(tx, auth, input.property_id);
        propertyId = input.property_id;
        if (input.unit_id) {
          const unit = await tx.one('SELECT 1 FROM units WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL', [input.unit_id, propertyId]);
          if (!unit) throw fieldError('unit_id', 'NOT_IN_PROPERTY', 'This unit does not belong to the chosen property.');
          unitId = input.unit_id;
        }
      }

      const id = uuidv7();
      const reference = await nextReference(tx, 'MR');
      const source = auth.role === 'TENANT' ? 'TENANT' : auth.role === 'PROPERTY_MANAGER' ? 'MANAGER' : 'OWNER';
      await tx.exec(
        `INSERT INTO maintenance_requests (id, organization_id, reference_no, property_id, unit_id, lease_id, tenant_id, raised_by_user_id, source,
                                           category, status, title, description, location_note, created_by, updated_by)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8, $9, 'CREATED', $10, $11, $12, $7, $7)`,
        [id, reference, propertyId, unitId, leaseId, viewer.tenantId, auth.userId, source, input.category, input.title, input.description, input.location_note],
      );
      await this.core.recordCreated(tx, auth, id);
      await this.core.attach(tx, auth, id, input.attachment_file_ids ?? [], 'REPORTED');
      await this.audit.record(tx, auth, {
        action: 'maintenance.created',
        resourceType: 'MAINTENANCE_REQUEST',
        resourceId: id,
        resourceRef: reference,
        newValue: { status: 'CREATED', property_id: propertyId, unit_id: unitId, source, category: input.category, title: input.title },
      });
      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, { property_id: propertyId, assigned_manager_user_id: null }),
        category: 'MAINTENANCE',
        title: `New maintenance request ${reference}`,
        body: `${input.title} (${input.category.replace(/_/g, ' ').toLowerCase()}). It needs to be reviewed.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: id,
      });
      return this.reader.detail(tx, viewer, id);
    });
  }

  /** The raiser or staff may correct a request until it has been triaged. */
  update(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof UpdateMaintenanceBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, viewer, req) => {
      if (!viewer.staff && req.raised_by_user_id !== auth.userId) throw AppError.forbidden();
      expectStatus(req, ['CREATED'], 'edit');
      if (Object.values(input).every((value) => value === undefined)) return;
      await this.core.updateRequest(tx, auth, req, input, 'maintenance.updated');
    });
  }

  // -- Triage and assignment ----------------------------------------------------------------------

  triage(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof TriageBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['CREATED'], 'triage');
      const settings = await orgSettings(tx);
      const isEmergency = input.is_emergency ?? false;
      const estimate = input.estimated_cost_amount ?? null;
      const directLimit = isEmergency ? settings.emergency_spend_limit_amount : settings.direct_assign_limit_amount;
      await this.core.moveRequest(tx, auth, req, 'TRIAGED', 'triage', 'maintenance.triaged', {
        set: {
          priority: input.priority,
          is_emergency: isEmergency,
          estimated_cost_amount: estimate,
          // Unless staff say otherwise: quotations are needed when the cost is unknown or above the direct-assignment limit.
          requires_quotation: input.requires_quotation ?? (estimate === null || estimate > directLimit),
          sla_resolve_due_at: new Date(Date.now() + settings.sla_resolve_hours[input.priority] * 3_600_000),
        },
      });
      await this.core.notify(tx, auth, {
        userIds: [await this.core.tenantOrRaiser(tx, req)],
        category: 'MAINTENANCE',
        title: `Your request ${req.reference_no} was reviewed`,
        body: `"${req.title}" has been given priority ${input.priority}${isEmergency ? ' and is being handled as an emergency' : ''}.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
    });
  }

  private async activeVendors(tx: Tx, vendorIds: string[]): Promise<{ id: string; business_name: string; user_id: string | null }[]> {
    const rows = await tx.query<{ id: string; business_name: string; user_id: string | null; status: string }>(
      'SELECT id, business_name, user_id, status FROM vendors WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL',
      [vendorIds],
    );
    if (rows.length !== vendorIds.length || rows.some((row) => row.status !== 'ACTIVE')) {
      throw AppError.unprocessable('VENDOR_NOT_ACTIVE', 'Choose active vendors of this organization.');
    }
    return rows;
  }

  /**
   * TRIAGED to ASSIGNED. With a vendor this is a direct assignment, with no quotations, and is
   * allowed only up to the organization's limit (the emergency limit for an emergency). A vendor
   * may also be chosen later, while the request is ASSIGNED and has no work order in force.
   */
  assign(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof AssignBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, input.vendor_id ? ['TRIAGED', 'ASSIGNED'] : ['TRIAGED'], 'assign');
      if (await this.core.lockLiveWorkOrder(tx, req.id)) {
        throw new AppError(409, 'MAINTENANCE_INVALID_TRANSITION', 'A work order is already in force for this request.');
      }

      let managerId = req.assigned_manager_user_id;
      if (auth.role === 'PROPERTY_MANAGER') managerId = auth.userId;
      else if (!managerId) {
        const primary = await tx.one<{ manager_user_id: string }>(
          `SELECT manager_user_id FROM property_assignments WHERE property_id = $1 AND ends_on IS NULL ORDER BY (role = 'PRIMARY') DESC, created_at LIMIT 1`,
          [req.property_id],
        );
        managerId = primary?.manager_user_id ?? auth.userId;
      }

      if (!input.vendor_id) {
        await this.core.moveRequest(tx, auth, req, 'ASSIGNED', 'assign', 'maintenance.assigned', { set: { assigned_manager_user_id: managerId } });
        return;
      }

      const [vendor] = await this.activeVendors(tx, [input.vendor_id]);
      const amount = input.amount ?? req.estimated_cost_amount;
      if (amount === null || amount === undefined) throw fieldError('amount', 'REQUIRED', 'Give the agreed amount for a direct assignment.');
      const settings = await orgSettings(tx);
      const limit = req.is_emergency ? settings.emergency_spend_limit_amount : settings.direct_assign_limit_amount;
      if (amount > limit) {
        throw AppError.unprocessable(
          'DIRECT_ASSIGN_LIMIT_EXCEEDED',
          `A vendor can be assigned without quotations up to ${rupees(limit)}${req.is_emergency ? ' for an emergency' : ''}. Request quotations instead.`,
        );
      }

      const set = { assigned_manager_user_id: managerId, assigned_vendor_id: vendor.id, approved_cost_amount: amount, approved_by: auth.userId, approved_at: new Date() };
      if (req.status === 'TRIAGED') await this.core.moveRequest(tx, auth, req, 'ASSIGNED', 'assign', 'maintenance.assigned', { set });
      else await this.core.updateRequest(tx, auth, req, set, 'maintenance.vendor_assigned');
      // The request stays ASSIGNED until the vendor starts the work.
      await this.core.issueWorkOrder(tx, auth, req, { vendorId: vendor.id, quotationId: null, scope: input.scope ?? req.title, amount });
    });
  }

  // -- Quotations ---------------------------------------------------------------------------------

  /**
   * Invites vendors to quote. ASSIGNED to QUOTATION_REQUIRED; may be repeated later to invite more.
   * Each vendor gets their own request and never learns who else was asked.
   */
  requestQuotations(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof QuotationRequestBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['ASSIGNED', 'QUOTATION_REQUIRED', 'QUOTATION_RECEIVED'], 'request quotations');
      if (req.status === 'ASSIGNED' && (await this.core.lockLiveWorkOrder(tx, req.id))) {
        throw new AppError(409, 'MAINTENANCE_INVALID_TRANSITION', 'A work order is already in force for this request.');
      }
      const due = input.respond_by ?? respondBy(req.priority);
      if (due.getTime() <= Date.now()) throw fieldError('respond_by', 'IN_THE_PAST', 'Choose a time in the future.');

      const vendorIds = [...new Set(input.vendor_ids)];
      const vendors = await this.activeVendors(tx, vendorIds);
      const existing = await tx.query<{ id: string; vendor_id: string; status: string }>(
        'SELECT id, vendor_id, status FROM quotation_requests WHERE maintenance_request_id = $1 FOR UPDATE',
        [req.id],
      );
      const open = new Set(existing.filter((row) => includes(['SENT', 'VIEWED', 'QUOTED'] as const, row.status)).map((row) => row.vendor_id));
      const fresh = vendors.filter((vendor) => !open.has(vendor.id));
      const settings = await orgSettings(tx);
      if (open.size + fresh.length < settings.quotation_min_count) {
        throw AppError.unprocessable('QUOTATION_MIN_VENDORS', `Invite at least ${settings.quotation_min_count} vendors to quote.`);
      }

      for (const vendor of fresh) {
        // A vendor who declined, or whose request lapsed, can be asked again.
        const closed = existing.find((row) => row.vendor_id === vendor.id);
        const quotationRequestId = closed?.id ?? uuidv7();
        if (closed) {
          await tx.exec(
            `UPDATE quotation_requests SET status = 'SENT', scope_note = $2, respond_by = $3, sent_by = $4, viewed_at = NULL, responded_at = NULL WHERE id = $1`,
            [closed.id, input.scope_note, due, auth.userId],
          );
        } else {
          await tx.exec(
            `INSERT INTO quotation_requests (id, organization_id, maintenance_request_id, vendor_id, status, scope_note, respond_by, sent_by)
             VALUES ($1, app_org(), $2, $3, 'SENT', $4, $5, $6)`,
            [quotationRequestId, req.id, vendor.id, input.scope_note, due, auth.userId],
          );
        }
        await this.audit.record(tx, auth, {
          action: 'quotation_request.sent',
          resourceType: 'QUOTATION_REQUEST',
          resourceId: quotationRequestId,
          resourceRef: req.reference_no,
          oldValue: closed ? { status: closed.status } : null,
          newValue: { status: 'SENT', vendor_id: vendor.id, respond_by: due },
        });
        await this.core.notify(tx, auth, {
          userIds: [vendor.user_id],
          category: 'QUOTATION',
          title: 'You are invited to quote',
          body: `Please send a quotation for "${req.title}" (${req.reference_no}).`,
          entityType: 'QUOTATION_REQUEST',
          entityId: quotationRequestId,
          priority: req.priority === 'P1' ? 'HIGH' : 'NORMAL',
        });
      }

      const invited = { invited_vendor_ids: fresh.map((vendor) => vendor.id) };
      if (req.status === 'ASSIGNED') {
        await this.core.moveRequest(tx, auth, req, 'QUOTATION_REQUIRED', 'request quotations', 'maintenance.quotations_requested', { set: { requires_quotation: true } });
      } else if (fresh.length > 0) {
        await this.core.updateRequest(tx, auth, req, {}, 'maintenance.more_quotations_requested', `${invited.invited_vendor_ids.length} more vendor(s) invited.`);
      }
    });
  }

  /**
   * QUOTATION_RECEIVED to OWNER_APPROVAL. The manager names the quotation they recommend; if it is
   * not the lowest total they must say why.
   */
  submitForApproval(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof SubmitForApprovalBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['QUOTATION_RECEIVED'], 'submit for approval');
      const settings = await orgSettings(tx);
      const live = await this.core.lockLiveQuotations(tx, req.id);
      if (live.length < settings.quotation_min_count) {
        throw AppError.unprocessable('QUOTATION_MIN_NOT_MET', `At least ${settings.quotation_min_count} quotations are needed before asking for approval; ${live.length} received.`);
      }
      const chosen = await this.pick(tx, req, live, input.recommended_quotation_id, 'recommended_quotation_id', 'recommend');
      if (chosen.valid_until < (await orgToday(tx))) throw AppError.conflict('QUOTATION_EXPIRED', 'This quotation is past its validity date.');
      const lowest = Math.min(...live.map((q) => q.total_amount));
      if (chosen.total_amount > lowest && !input.note) {
        throw AppError.unprocessable('JUSTIFICATION_REQUIRED', 'Say why you recommend a quotation that is not the lowest total.');
      }

      // One recommendation at a time: an earlier one returns to the pool first.
      for (const q of live) {
        if (q.status === 'RECOMMENDED' && q.id !== chosen.id) await this.core.moveQuotation(tx, auth, q, 'SUBMITTED', 'recommend', 'quotation.recommendation_removed');
      }
      if (chosen.status !== 'RECOMMENDED') {
        await this.core.moveQuotation(tx, auth, chosen, 'RECOMMENDED', 'recommend', 'quotation.recommended', {
          reason: input.note,
          set: { recommended_by: auth.userId, recommendation_note: input.note },
        });
      }
      await this.core.moveRequest(tx, auth, req, 'OWNER_APPROVAL', 'submit for approval', 'maintenance.submitted_for_approval', { reason: input.note });

      await this.core.notify(tx, auth, {
        userIds: await this.core.ownerIds(tx),
        category: 'QUOTATION',
        title: `Approval needed for ${req.reference_no}`,
        body: `${live.length} quotations were received for "${req.title}". ${chosen.quotation_no} (${rupees(chosen.total_amount)}) is recommended. Your decision is needed.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
        priority: 'HIGH',
      });
    });
  }

  /** The quotation the caller named, which must be one still in the running for this request. */
  private async pick(tx: Tx, req: RequestRow, live: QuotationRow[], quotationId: string, field: string, verb: string): Promise<QuotationRow> {
    const chosen = live.find((q) => q.id === quotationId);
    if (chosen) return chosen;
    const other = await tx.one<{ status: QuotationRow['status'] }>('SELECT status FROM quotations WHERE id = $1 AND maintenance_request_id = $2', [quotationId, req.id]);
    if (other && other.status !== 'DRAFT') throw AppError.invalidTransition('QUOTATION', other.status, verb);
    throw fieldError(field, 'NOT_FOUND', 'Choose one of the quotations submitted for this request.');
  }

  /**
   * Approves the quotation named in the request body; there is no default. An owner or
   * administrator decides from QUOTATION_RECEIVED or OWNER_APPROVAL. A property manager decides
   * only from QUOTATION_RECEIVED, with enough quotations in hand, up to the manager's limit.
   * Going against the recommendation, or with none past the lowest total, needs a reason.
   */
  approve(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof ApproveBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, viewer, req) => {
      expectStatus(req, ['QUOTATION_RECEIVED', 'OWNER_APPROVAL'], 'approve');
      if (!viewer.owner && req.status === 'OWNER_APPROVAL') throw AppError.forbidden('This request is waiting for the owner\'s decision.');
      const settings = await orgSettings(tx);
      const live = await this.core.lockLiveQuotations(tx, req.id);
      const chosen = await this.pick(tx, req, live, input.quotation_id, 'quotation_id', 'approve');

      if (!viewer.owner) {
        if (live.length < settings.quotation_min_count) {
          throw AppError.unprocessable('QUOTATION_MIN_NOT_MET', `At least ${settings.quotation_min_count} quotations are needed before a manager can approve; ${live.length} received.`);
        }
        if (chosen.total_amount > settings.manager_approval_limit_amount) {
          throw new AppError(403, 'APPROVAL_LIMIT_EXCEEDED', `A manager can approve up to ${rupees(settings.manager_approval_limit_amount)}. Submit this quotation for the owner's approval.`);
        }
      }
      if (chosen.valid_until < (await orgToday(tx))) throw AppError.conflict('QUOTATION_EXPIRED', 'This quotation is past its validity date. Ask the vendor to revise it.');

      const recommended = live.find((q) => q.status === 'RECOMMENDED');
      const lowest = Math.min(...live.map((q) => q.total_amount));
      const againstAdvice = recommended ? chosen.id !== recommended.id : chosen.total_amount > lowest;
      if (againstAdvice && !input.reason) {
        throw AppError.unprocessable(
          'JUSTIFICATION_REQUIRED',
          recommended ? 'Say why you are approving a quotation other than the recommended one.' : 'Say why you are approving a quotation that is not the lowest total.',
        );
      }

      const now = new Date();
      const passedOver = live.filter((q) => q.id !== chosen.id);
      for (const q of passedOver) {
        await this.core.moveQuotation(tx, auth, q, 'NOT_SELECTED', 'approve', 'quotation.not_selected', { set: { decided_by: auth.userId, decided_at: now } });
      }
      await this.core.moveQuotation(tx, auth, chosen, 'APPROVED', 'approve', 'quotation.approved', {
        reason: input.reason,
        set: { decided_by: auth.userId, decided_at: now, decision_reason: input.reason },
      });
      await this.core.moveRequest(tx, auth, req, 'APPROVED', 'approve', 'maintenance.approved', {
        reason: input.reason,
        set: { approved_quotation_id: chosen.id, approved_cost_amount: chosen.total_amount, approved_by: auth.userId, approved_at: now, assigned_vendor_id: chosen.vendor_id },
      });

      const items = await tx.query<{ description: string; quantity: number; unit: string | null }>(
        'SELECT description, quantity, unit FROM quotation_items WHERE quotation_id = $1 ORDER BY line_no',
        [chosen.id],
      );
      const scope = [`As quoted in ${chosen.quotation_no}:`, ...items.map((item, i) => `${i + 1}. ${item.description} (${item.quantity}${item.unit ? ` ${item.unit}` : ''})`)]
        .join('\n')
        .slice(0, 4000);
      // Tells the chosen vendor.
      await this.core.issueWorkOrder(tx, auth, req, { vendorId: chosen.vendor_id, quotationId: chosen.id, scope, amount: chosen.total_amount });

      // The other vendors learn only that they were not chosen: no name, no amount.
      for (const q of passedOver) {
        await this.core.notify(tx, auth, {
          userIds: [await this.core.vendorUserId(tx, q.vendor_id)],
          category: 'QUOTATION',
          title: 'Your quotation was not selected',
          body: `Thank you for quoting for "${req.title}" (${req.reference_no}). Another quotation was chosen this time.`,
          entityType: 'QUOTATION_REQUEST',
          entityId: q.quotation_request_id,
        });
      }
      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'QUOTATION',
        title: `Quotation approved for ${req.reference_no}`,
        body: `${chosen.quotation_no} (${rupees(chosen.total_amount)}) was approved for "${req.title}". A work order has been issued.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
      await this.core.notify(tx, auth, {
        userIds: [await this.core.tenantOrRaiser(tx, req)],
        category: 'MAINTENANCE',
        title: 'Work approved',
        body: `The work for "${req.title}" (${req.reference_no}) has been approved. The vendor will be in touch to arrange a visit.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
    });
  }

  /**
   * The owner turns the recommendation down: OWNER_APPROVAL to QUOTATION_REQUIRED. If enough other
   * quotations are still open, the request moves straight on to QUOTATION_RECEIVED so the manager
   * can recommend another.
   */
  reject(auth: AuthContext, id: string, ifMatch: string | undefined, reason: string): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['OWNER_APPROVAL'], 'reject');
      const settings = await orgSettings(tx);
      const live = await this.core.lockLiveQuotations(tx, req.id);
      const recommended = live.find((q) => q.status === 'RECOMMENDED');
      if (recommended) {
        await this.core.moveQuotation(tx, auth, recommended, 'REJECTED', 'reject', 'quotation.rejected', {
          reason,
          set: { decided_by: auth.userId, decided_at: new Date(), decision_reason: reason },
        });
      }
      await this.core.moveRequest(tx, auth, req, 'QUOTATION_REQUIRED', 'reject', 'maintenance.rejected', { reason, set: { rejection_count: req.rejection_count + 1 } });
      const remaining = live.filter((q) => q.status === 'SUBMITTED').length;
      if (remaining >= settings.quotation_min_count) {
        await this.core.moveRequest(tx, auth, req, 'QUOTATION_RECEIVED', 'record a quotation', 'maintenance.quotation_received', {
          reason: `${remaining} other quotations are still open.`,
        });
      }

      await this.core.notify(tx, auth, {
        userIds: await this.core.managerIds(tx, req),
        category: 'QUOTATION',
        title: `Recommendation rejected for ${req.reference_no}`,
        body: `The recommended quotation for "${req.title}" was rejected: ${reason}`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
        priority: 'HIGH',
      });
      if (recommended) {
        await this.core.notify(tx, auth, {
          userIds: [await this.core.vendorUserId(tx, recommended.vendor_id)],
          category: 'QUOTATION',
          title: 'Your quotation was not accepted',
          body: `Your quotation ${recommended.quotation_no} for "${req.title}" (${req.reference_no}) was not accepted.`,
          entityType: 'QUOTATION_REQUEST',
          entityId: recommended.quotation_request_id,
        });
      }
    });
  }

  // -- Work, on the vendor's behalf ---------------------------------------------------------------------

  start(auth: AuthContext, id: string, ifMatch: string | undefined, beforeFileIds: string[]): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      await this.work.startWork(tx, auth, req, await this.core.lockLiveWorkOrder(tx, req.id), beforeFileIds);
    });
  }

  complete(auth: AuthContext, id: string, ifMatch: string | undefined, afterFileIds: string[], note: string): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      await this.work.completeWork(tx, auth, req, await this.core.lockLiveWorkOrder(tx, req.id), afterFileIds, note);
    });
  }

  hold(auth: AuthContext, id: string, ifMatch: string | undefined, reason: string): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['WORK_IN_PROGRESS'], 'put on hold');
      const wo = await this.core.lockLiveWorkOrder(tx, req.id);
      if (wo) await this.core.moveWorkOrder(tx, auth, wo, 'ON_HOLD', 'put on hold', 'work_order.held', { reason });
      await this.core.moveRequest(tx, auth, req, 'ON_HOLD', 'put on hold', 'maintenance.held', { reason });
      await this.core.notify(tx, auth, {
        userIds: [await this.core.vendorUserId(tx, wo?.vendor_id ?? null), await this.core.tenantOrRaiser(tx, req)],
        category: 'MAINTENANCE',
        title: 'Work is on hold',
        body: `Work on "${req.title}" (${req.reference_no}) has been put on hold: ${reason}`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
    });
  }

  resume(auth: AuthContext, id: string, ifMatch: string | undefined): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['ON_HOLD'], 'resume');
      const wo = await this.core.lockLiveWorkOrder(tx, req.id);
      if (wo) {
        if (wo.status !== 'ON_HOLD') throw AppError.invalidTransition('WORK_ORDER', wo.status, 'resume');
        await this.core.moveWorkOrder(tx, auth, wo, 'IN_PROGRESS', 'resume', 'work_order.resumed');
      }
      await this.core.moveRequest(tx, auth, req, 'WORK_IN_PROGRESS', 'resume', 'maintenance.resumed');
      await this.core.notify(tx, auth, {
        userIds: [await this.core.vendorUserId(tx, wo?.vendor_id ?? null), await this.core.tenantOrRaiser(tx, req)],
        category: 'MAINTENANCE',
        title: 'Work has resumed',
        body: `Work on "${req.title}" (${req.reference_no}) is no longer on hold.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
    });
  }

  // -- Confirming and closing ---------------------------------------------------------------------------

  /** Verification by the tenant who raised the request, or by staff. Tenants reach only their own requests. */
  verify(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof VerifyBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, (tx, _viewer, req) => this.verifyRequest(tx, auth, req, { rating: input.rating ?? null, reason: input.note }));
  }

  /**
   * COMPLETED to VERIFIED, the work order with it. Also used by the scheduled job when the tenant
   * has not answered in time. The warranty runs from today for as long as the approved quotation promised.
   */
  async verifyRequest(tx: Tx, actor: Actor, req: RequestRow, opts: { rating?: number | null; reason?: string | null }): Promise<void> {
    expectStatus(req, ['COMPLETED'], 'verify');
    const wo = await this.core.lockLiveWorkOrder(tx, req.id);
    const now = new Date();
    await this.core.moveRequest(tx, actor, req, 'VERIFIED', 'verify', 'maintenance.verified', {
      reason: opts.reason,
      set: { verified_at: now, verified_by: actorUserId(actor), ...(opts.rating ? { tenant_rating: opts.rating } : {}) },
    });
    if (wo) {
      const warranty = wo.quotation_id
        ? await tx.one<{ until: string }>('SELECT ($2::date + q.warranty_days) AS until FROM quotations q WHERE q.id = $1 AND q.warranty_days > 0', [
            wo.quotation_id,
            await orgToday(tx),
          ])
        : null;
      await this.core.moveWorkOrder(tx, actor, wo, 'VERIFIED', 'verify', 'work_order.verified', { set: { verified_at: now, warranty_until: warranty?.until ?? null } });
      await this.core.notify(tx, actor, {
        userIds: [await this.core.vendorUserId(tx, wo.vendor_id)],
        category: 'MAINTENANCE',
        title: 'Your work was confirmed',
        body: `The work for "${req.title}" (${wo.work_order_no}) has been confirmed.`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
      });
    }
    await this.core.notify(tx, actor, {
      userIds: await this.core.managerIds(tx, req),
      category: 'MAINTENANCE',
      title: `${req.reference_no} is ready to close`,
      body: `The work for "${req.title}" was confirmed. Record the actual cost to close the request.`,
      entityType: 'MAINTENANCE_REQUEST',
      entityId: req.id,
    });
  }

  /** The work is not right: COMPLETED back to WORK_IN_PROGRESS, the work order to REWORK. */
  reopen(auth: AuthContext, id: string, ifMatch: string | undefined, reason: string): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, _viewer, req) => {
      expectStatus(req, ['COMPLETED'], 'reopen');
      const wo = await this.core.lockLiveWorkOrder(tx, req.id);
      if (wo) await this.core.moveWorkOrder(tx, auth, wo, 'REWORK', 'reopen', 'work_order.rework', { reason, set: { completed_at: null } });
      await this.core.moveRequest(tx, auth, req, 'WORK_IN_PROGRESS', 'reopen', 'maintenance.reopened', { reason, set: { completed_at: null } });
      await this.core.notify(tx, auth, {
        userIds: [await this.core.vendorUserId(tx, wo?.vendor_id ?? null), ...(await this.core.managerIds(tx, req))],
        category: 'MAINTENANCE',
        title: `Work reopened for ${req.reference_no}`,
        body: `The work for "${req.title}" was not accepted and needs another visit: ${reason}`,
        entityType: wo ? 'WORK_ORDER' : 'MAINTENANCE_REQUEST',
        entityId: wo ? wo.id : req.id,
        priority: 'HIGH',
      });
    });
  }

  /**
   * VERIFIED to CLOSED. Books the actual cost: the work order is closed, the vendor's job count
   * goes up, and exactly one expense is recorded for the work order (a unique index makes a second
   * one impossible). Work the organization did itself has no work order and closes at zero cost.
   */
  close(auth: AuthContext, id: string, ifMatch: string | undefined, input: z.infer<typeof CloseBody>): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, viewer, req) => {
      expectStatus(req, ['VERIFIED'], 'close');
      const actual = input.actual_cost_amount;
      if (actual === null || actual === undefined) throw AppError.unprocessable('ACTUAL_COST_REQUIRED', 'Enter the actual cost to close the request.');
      const wo = await this.core.lockLiveWorkOrder(tx, req.id);
      const now = new Date();

      if (!wo) {
        if (actual !== 0) throw fieldError('actual_cost_amount', 'NO_WORK_ORDER', 'A request with no work order closes at zero cost. Record other spending as an expense.');
        await this.core.moveRequest(tx, auth, req, 'CLOSED', 'close', 'maintenance.closed', { set: { actual_cost_amount: 0, closed_at: now } });
        return;
      }

      const pending = await tx.one(`SELECT 1 FROM work_order_variations WHERE work_order_id = $1 AND status = 'REQUESTED' LIMIT 1`, [wo.id]);
      if (pending) throw AppError.conflict('VARIATION_PENDING', 'Decide the open variation request before closing.');
      const ceiling = wo.approved_amount + wo.variation_amount;
      if (actual > ceiling && !viewer.owner) {
        throw new AppError(403, 'APPROVAL_LIMIT_EXCEEDED', `The actual cost is above the approved ${rupees(ceiling)}. An owner has to close this request.`);
      }

      const invoiceFileId = input.vendor_invoice_file_id ?? null;
      if (invoiceFileId) await this.core.attach(tx, auth, req.id, [invoiceFileId], 'INVOICE');
      const paymentStatus = actual > 0 && wo.paid_amount >= actual ? 'PAID' : wo.paid_amount > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
      await this.core.moveWorkOrder(tx, auth, wo, 'CLOSED', 'close', 'work_order.closed', {
        set: { actual_amount: actual, closed_at: now, vendor_invoice_no: input.vendor_invoice_no, vendor_invoice_file_id: invoiceFileId, payment_status: paymentStatus },
      });
      await this.core.moveRequest(tx, auth, req, 'CLOSED', 'close', 'maintenance.closed', { set: { actual_cost_amount: actual, closed_at: now } });
      await tx.exec('UPDATE vendors SET jobs_completed = jobs_completed + 1, version = version + 1 WHERE id = $1', [wo.vendor_id]);

      const expenseId = uuidv7();
      const expenseNo = await nextReference(tx, 'EXP');
      const expenseStatus = paymentStatus === 'PAID' ? 'PAID' : 'APPROVED';
      await tx.exec(
        `INSERT INTO expenses (id, organization_id, expense_no, property_id, unit_id, category, vendor_id, work_order_id, description, expense_date,
                               amount, tax_amount, total_amount, currency, status, receipt_file_id, approved_by, approved_at, created_by, updated_by)
         VALUES ($1, app_org(), $2, $3, $4, 'MAINTENANCE', $5, $6, $7, $8, $9, 0, $9, $10, $11, $12, $13, now(), $13, $13)`,
        [
          expenseId, expenseNo, req.property_id, req.unit_id, wo.vendor_id, wo.id, `${req.reference_no}: ${req.title}`.slice(0, 500), await orgToday(tx),
          actual, req.currency, expenseStatus, invoiceFileId, auth.userId,
        ],
      );
      await this.audit.record(tx, auth, {
        action: 'expense.created',
        resourceType: 'EXPENSE',
        resourceId: expenseId,
        resourceRef: expenseNo,
        newValue: { status: expenseStatus, category: 'MAINTENANCE', work_order_id: wo.id, vendor_id: wo.vendor_id, total_amount: actual },
      });

      await this.core.notify(tx, auth, {
        userIds: [await this.core.vendorUserId(tx, wo.vendor_id)],
        category: 'MAINTENANCE',
        title: `Work order ${wo.work_order_no} closed`,
        body: `The job "${req.title}" has been closed.`,
        entityType: 'WORK_ORDER',
        entityId: wo.id,
      });
      await this.core.notify(tx, auth, {
        userIds: [await this.core.tenantOrRaiser(tx, req)],
        category: 'MAINTENANCE',
        title: `Request ${req.reference_no} closed`,
        body: `"${req.title}" has been closed.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
    });
  }

  /**
   * Cancels a request: the raiser while it is still CREATED, staff from any state the state machine
   * allows. A work order in force is cancelled with it, open quotation requests are closed, and
   * quotations still in the running are marked not selected.
   */
  cancel(auth: AuthContext, id: string, ifMatch: string | undefined, reason: string): Promise<MaintenanceDetail> {
    return this.change(auth, id, ifMatch, async (tx, viewer, req) => {
      if (!viewer.staff && !(req.raised_by_user_id === auth.userId && req.status === 'CREATED')) {
        throw AppError.forbidden('You can cancel a request only before it has been reviewed. Ask your property manager.');
      }
      if (!MAINTENANCE_TRANSITIONS[req.status].includes('CANCELLED')) throw AppError.invalidTransition('MAINTENANCE', req.status, 'cancel');

      const vendorIds = new Set<string>();
      const wo = await this.core.lockLiveWorkOrder(tx, req.id);
      if (wo) {
        await this.core.moveWorkOrder(tx, auth, wo, 'CANCELLED', 'cancel', 'work_order.cancelled', { reason });
        vendorIds.add(wo.vendor_id);
      }
      const invitations = await tx.query<{ id: string; vendor_id: string; status: string }>(
        `SELECT id, vendor_id, status FROM quotation_requests WHERE maintenance_request_id = $1 AND status IN ('SENT','VIEWED','QUOTED') FOR UPDATE`,
        [req.id],
      );
      for (const invitation of invitations) {
        vendorIds.add(invitation.vendor_id);
        if (invitation.status === 'QUOTED') continue;
        await tx.exec(`UPDATE quotation_requests SET status = 'CANCELLED' WHERE id = $1`, [invitation.id]);
        await this.audit.record(tx, auth, {
          action: 'quotation_request.cancelled',
          resourceType: 'QUOTATION_REQUEST',
          resourceId: invitation.id,
          resourceRef: req.reference_no,
          oldValue: { status: invitation.status },
          newValue: { status: 'CANCELLED' },
          reason,
        });
      }
      const quotations = await tx.query<QuotationRow>(
        `SELECT * FROM quotations WHERE maintenance_request_id = $1 AND status IN ('DRAFT','SUBMITTED','RECOMMENDED') ORDER BY quotation_no FOR UPDATE`,
        [req.id],
      );
      for (const q of quotations) {
        if (q.status === 'DRAFT') await this.core.moveQuotation(tx, auth, q, 'EXPIRED', 'cancel', 'quotation.expired', { reason: 'The request was cancelled.' });
        else await this.core.moveQuotation(tx, auth, q, 'NOT_SELECTED', 'cancel', 'quotation.not_selected', { reason: 'The request was cancelled.' });
      }
      await this.core.moveRequest(tx, auth, req, 'CANCELLED', 'cancel', 'maintenance.cancelled', { reason, set: { cancel_reason: reason } });

      const vendorUsers: (string | null)[] = [];
      for (const vendorId of vendorIds) vendorUsers.push(await this.core.vendorUserId(tx, vendorId));
      await this.core.notify(tx, auth, {
        userIds: vendorUsers,
        category: 'MAINTENANCE',
        title: `Request ${req.reference_no} was cancelled`,
        body: `"${req.title}" has been cancelled. No further work or quotation is needed.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
      await this.core.notify(tx, auth, {
        userIds: [await this.core.tenantOrRaiser(tx, req), ...(await this.core.managerIds(tx, req))],
        category: 'MAINTENANCE',
        title: `Request ${req.reference_no} was cancelled`,
        body: `"${req.title}" was cancelled: ${reason}`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
    });
  }

  // -- Comments and attachments -------------------------------------------------------------------------

  comments(auth: AuthContext, id: string): Promise<MaintenanceComment[]> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      await this.reader.assertVisible(tx, viewer, id);
      return this.reader.comments(tx, viewer, id, await this.engaged(tx, viewer, id));
    });
  }

  private async engaged(tx: Tx, viewer: Viewer, requestId: string): Promise<boolean> {
    if (!viewer.vendorId) return false;
    const row = await tx.one(
      `SELECT 1 FROM work_orders WHERE maintenance_request_id = $1 AND vendor_id = $2
         AND status IN ('ACCEPTED','SCHEDULED','IN_PROGRESS','ON_HOLD','COMPLETED','REWORK','VERIFIED','CLOSED') LIMIT 1`,
      [requestId, viewer.vendorId],
    );
    return !!row;
  }

  /** Tenants post to ALL or their own thread, vendors to ALL or the vendor thread, staff anywhere. */
  addComment(auth: AuthContext, id: string, input: z.infer<typeof CommentBody>): Promise<MaintenanceComment> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      await this.reader.assertVisible(tx, viewer, id);
      const visibility = input.visibility ?? 'ALL';
      const allowed: readonly string[] = viewer.staff ? COMMENT_VISIBILITIES : viewer.tenantId ? ['ALL', 'TENANT_THREAD'] : ['ALL', 'VENDOR_THREAD'];
      if (!allowed.includes(visibility)) throw AppError.forbidden('You cannot post to this thread.');

      const req = await tx.one<RequestRow>('SELECT * FROM maintenance_requests WHERE id = $1', [id]);
      const commentId = uuidv7();
      await tx.exec(
        `INSERT INTO maintenance_comments (id, organization_id, maintenance_request_id, author_user_id, visibility, body)
         VALUES ($1, app_org(), $2, $3, $4, $5)`,
        [commentId, id, auth.userId, visibility, input.body],
      );

      // Everyone else who can read the comment. What one vendor writes is never shown to another.
      const audience: (string | null)[] = await this.core.managerIds(tx, req!);
      if (visibility === 'OWNER_THREAD') audience.push(...(await this.core.ownerIds(tx)));
      if (visibility === 'ALL' || visibility === 'TENANT_THREAD') audience.push(await this.core.tenantOrRaiser(tx, req!));
      if ((visibility === 'ALL' || visibility === 'VENDOR_THREAD') && !viewer.vendorId) {
        if (req!.assigned_vendor_id) audience.push(await this.core.vendorUserId(tx, req!.assigned_vendor_id));
        else {
          const invited = await tx.query<{ user_id: string | null }>(
            `SELECT v.user_id FROM quotation_requests qr JOIN vendors v ON v.id = qr.vendor_id
             WHERE qr.maintenance_request_id = $1 AND qr.status IN ('SENT','VIEWED','QUOTED')`,
            [id],
          );
          audience.push(...invited.map((row) => row.user_id));
        }
      }
      await this.core.notify(tx, auth, {
        userIds: audience,
        category: 'MAINTENANCE',
        title: `New comment on ${req!.reference_no}`,
        body: `There is a new comment on "${req!.title}".`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: id,
      });
      const [comment] = await this.reader.comments(tx, viewer, id, false, commentId);
      return comment;
    });
  }

  /**
   * Adds an uploaded file to a request. Tenants add what they report; a vendor adds evidence of
   * their own work, and their own invoice; staff any stage.
   */
  addAttachment(auth: AuthContext, id: string, input: z.infer<typeof AttachmentBody>): Promise<MaintenanceAttachment> {
    return this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      await this.reader.assertVisible(tx, viewer, id);
      const req = await tx.one<RequestRow>('SELECT * FROM maintenance_requests WHERE id = $1', [id]);
      if (req!.status === 'CLOSED' || req!.status === 'CANCELLED') throw AppError.invalidTransition('MAINTENANCE', req!.status, 'add files');

      let allowed: readonly string[] = ATTACHMENT_STAGES;
      if (viewer.tenantId) allowed = ['REPORTED', 'OTHER'];
      else if (viewer.vendorId) {
        const holdsWork = await tx.one(
          `SELECT 1 FROM work_orders WHERE maintenance_request_id = $1 AND vendor_id = $2 AND status NOT IN ('DECLINED','CANCELLED') LIMIT 1`,
          [id, viewer.vendorId],
        );
        allowed = holdsWork ? ['BEFORE', 'DURING', 'AFTER', 'INVOICE', 'OTHER'] : ['OTHER'];
      }
      if (!allowed.includes(input.stage)) throw AppError.forbidden('You cannot add a file at this stage.');

      const existing = await tx.one('SELECT 1 FROM maintenance_attachments WHERE maintenance_request_id = $1 AND file_id = $2', [id, input.file_id]);
      if (existing) throw AppError.conflict('CONFLICT', 'This file is already attached to the request.');
      await this.core.attach(tx, auth, id, [input.file_id], input.stage, { caption: input.caption });
      const created = await tx.one<{ id: string }>('SELECT id FROM maintenance_attachments WHERE maintenance_request_id = $1 AND file_id = $2', [id, input.file_id]);
      await this.audit.record(tx, auth, {
        action: 'maintenance.attachment_added',
        resourceType: 'MAINTENANCE_REQUEST',
        resourceId: id,
        resourceRef: req!.reference_no,
        newValue: { attachment_id: created!.id, file_id: input.file_id, stage: input.stage },
      });
      const attachments = await this.reader.attachments(tx, viewer, [id], new Map(), created!.id);
      return attachments.get(id)![0];
    });
  }
}
