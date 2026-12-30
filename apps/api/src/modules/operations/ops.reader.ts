import { Injectable } from '@nestjs/common';
import type {
  MaintenanceAction,
  MaintenanceAttachment,
  MaintenanceComment,
  MaintenanceDetail,
  MaintenanceRequest,
  OrgSettings,
  Quotation,
  QuotationComparison,
  QuotationItem,
  QuotationRequestSummary,
  StatusHistoryItem,
  VendorQuotationRequest,
  WorkOrder,
  WorkOrderAction,
  WorkOrderVariation,
} from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { Access, isOwner, isStaff, orgSettings } from '../../shared/kernel.js';
import { todayIn } from '../../shared/sql.js';
import { ENGAGED_WORK_ORDERS, MAINTENANCE_TRANSITIONS, includes, shownName, type Viewer } from './ops.common.js';

/** "Lakeview Residency / A-101", the label the other modules use for a unit. */
const UNIT_LABEL = `CASE WHEN u.id IS NULL THEN NULL ELSE p.name || ' / ' || u.unit_number END`;

const REQUEST_SQL = `
  SELECT mr.id, mr.reference_no, mr.status, mr.priority, mr.category, mr.title, mr.description, mr.location_note, mr.source,
         mr.property_id, p.name AS property_name, mr.unit_id, ${UNIT_LABEL} AS unit_label, mr.tenant_id, t.full_name AS tenant_name,
         ru.full_name AS raised_by_name, mr.raised_by_user_id, mr.assigned_manager_user_id, mu.full_name AS assigned_manager_name,
         mr.assigned_vendor_id, av.business_name AS assigned_vendor_name, mr.requires_quotation, mr.is_emergency,
         mr.estimated_cost_amount, mr.approved_cost_amount, mr.actual_cost_amount, mr.currency, mr.approved_quotation_id,
         mr.sla_resolve_due_at, mr.sla_breached, mr.completed_at, mr.verified_at, mr.closed_at, mr.tenant_rating, mr.cancel_reason,
         mr.version, mr.created_at, mr.updated_at`;
const REQUEST_FROM = `
  FROM maintenance_requests mr
  JOIN properties p ON p.id = mr.property_id
  LEFT JOIN units u ON u.id = mr.unit_id
  LEFT JOIN tenants t ON t.id = mr.tenant_id
  JOIN users ru ON ru.id = mr.raised_by_user_id
  LEFT JOIN users mu ON mu.id = mr.assigned_manager_user_id
  LEFT JOIN vendors av ON av.id = mr.assigned_vendor_id`;

const WORK_ORDER_SQL = `
  SELECT wo.id, wo.work_order_no, wo.maintenance_request_id, mr.reference_no, mr.title, mr.category, mr.priority,
         p.name AS property_name, ${UNIT_LABEL} AS unit_label,
         concat_ws(', ', CASE WHEN u.id IS NULL THEN NULL ELSE 'Unit ' || u.unit_number END, p.address_line1, p.address_line2,
                   p.locality, p.city, p.state_code || ' ' || p.postal_code) AS address,
         t.full_name AS site_contact_name, t.phone AS site_contact_phone,
         wo.quotation_id, wo.vendor_id, v.business_name AS vendor_name, wo.status, wo.scope, wo.approved_amount,
         wo.variation_amount, wo.actual_amount, wo.currency, wo.respond_by, wo.scheduled_start_at, wo.started_at,
         wo.completed_at, wo.completion_note, wo.verified_at, wo.closed_at, wo.warranty_until, wo.vendor_invoice_no,
         wo.payment_status, wo.paid_amount, wo.version, wo.created_at, mr.status AS request_status
  FROM work_orders wo
  JOIN maintenance_requests mr ON mr.id = wo.maintenance_request_id
  JOIN properties p ON p.id = mr.property_id
  LEFT JOIN units u ON u.id = mr.unit_id
  LEFT JOIN tenants t ON t.id = mr.tenant_id
  JOIN vendors v ON v.id = wo.vendor_id`;

const QUOTATION_SQL = `
  SELECT q.id, q.quotation_no, q.quotation_request_id, q.maintenance_request_id, q.vendor_id, v.business_name AS vendor_name,
         v.rating_avg AS vendor_rating_avg, v.jobs_completed AS vendor_jobs_completed, q.revision, q.status, q.material_amount,
         q.labour_amount, q.other_amount, q.discount_amount, q.tax_amount, q.total_amount, q.currency, q.estimated_days,
         q.warranty_days, q.valid_until, q.notes, q.submitted_at, q.recommendation_note, q.decision_reason, q.decided_by, q.version
  FROM quotations q
  JOIN vendors v ON v.id = q.vendor_id
  JOIN maintenance_requests mr ON mr.id = q.maintenance_request_id`;

const VENDOR_REQUEST_SQL = `
  SELECT qr.id, qr.maintenance_request_id, mr.reference_no, mr.title, mr.description, mr.category, mr.priority,
         p.name AS property_name, p.locality, p.city, ${UNIT_LABEL} AS unit_label, qr.scope_note, qr.respond_by, qr.status
  FROM quotation_requests qr
  JOIN maintenance_requests mr ON mr.id = qr.maintenance_request_id
  JOIN properties p ON p.id = mr.property_id
  LEFT JOIN units u ON u.id = mr.unit_id`;

/** Today's date in the organization's time zone. */
export async function orgToday(tx: Tx): Promise<string> {
  const row = await tx.one<{ timezone: string }>('SELECT timezone FROM organizations WHERE id = app_org()');
  return todayIn(row?.timezone ?? 'Asia/Kolkata');
}

/**
 * Everything that is read: who may see which request, and what each role gets to see of it.
 * State changes live in the services; they call back here to build their responses, so a write
 * returns exactly what the next read would.
 */
@Injectable()
export class OpsReader {
  constructor(private readonly access: Access) {}

  /** Resolves the caller once. Tenants and vendors without a record in this organization get 403. */
  async viewer(tx: Tx, auth: AuthContext): Promise<Viewer> {
    const viewer: Viewer = { auth, staff: isStaff(auth), owner: isOwner(auth), tenantId: null, vendorId: null };
    if (auth.role === 'TENANT') viewer.tenantId = (await this.access.tenantOf(tx, auth)).id;
    else if (auth.role === 'VENDOR') viewer.vendorId = (await this.access.vendorOf(tx, auth)).id;
    else if (!viewer.staff) throw AppError.forbidden();
    return viewer;
  }

  /**
   * SQL condition on `mr` for the requests the caller may see: owners and admins all of them, a
   * manager those of assigned properties, a tenant their own, a vendor those they were invited to
   * quote for or hold a work order for.
   */
  requestScope(viewer: Viewer, params: unknown[]): string {
    if (viewer.staff) return this.access.propertyFilter(viewer.auth, 'mr.property_id', params);
    if (viewer.tenantId) {
      params.push(viewer.tenantId);
      return `mr.tenant_id = $${params.length}`;
    }
    if (viewer.vendorId) {
      params.push(viewer.vendorId);
      const n = params.length;
      return `(EXISTS (SELECT 1 FROM quotation_requests sqr WHERE sqr.maintenance_request_id = mr.id AND sqr.vendor_id = $${n})
               OR EXISTS (SELECT 1 FROM work_orders swo WHERE swo.maintenance_request_id = mr.id AND swo.vendor_id = $${n}))`;
    }
    return 'FALSE';
  }

  /** 404 unless the request is in the caller's scope. */
  async assertVisible(tx: Tx, viewer: Viewer, id: string): Promise<void> {
    const params: unknown[] = [id];
    const row = await tx.one(`SELECT 1 FROM maintenance_requests mr WHERE mr.id = $1 AND ${this.requestScope(viewer, params)}`, params);
    if (!row) throw AppError.notFound('Maintenance request');
  }

  // -- Maintenance requests -----------------------------------------------------------------------

  /** Has this vendor accepted work on the request? Decides whether tenant details are shown. */
  private engagedColumn(viewer: Viewer, params: unknown[]): string {
    if (!viewer.vendorId) return 'FALSE';
    params.push(viewer.vendorId);
    return `EXISTS (SELECT 1 FROM work_orders ewo WHERE ewo.maintenance_request_id = mr.id AND ewo.vendor_id = $${params.length}
                    AND ewo.status IN ('ACCEPTED','SCHEDULED','IN_PROGRESS','ON_HOLD','COMPLETED','REWORK','VERIFIED','CLOSED'))`;
  }

  private async requestRows(tx: Tx, viewer: Viewer, where: string[], params: unknown[], tail = ''): Promise<any[]> {
    const engaged = this.engagedColumn(viewer, params);
    const scope = this.requestScope(viewer, params);
    return tx.query<any>(`${REQUEST_SQL}, ${engaged} AS vendor_engaged ${REQUEST_FROM} WHERE ${[scope, ...where].join(' AND ')} ${tail}`, params);
  }

  /** The request as this caller may see it. */
  private present(viewer: Viewer, row: any): MaintenanceRequest {
    const request: MaintenanceRequest = {
      id: row.id,
      reference_no: row.reference_no,
      status: row.status,
      priority: row.priority,
      category: row.category,
      title: row.title,
      description: row.description,
      location_note: row.location_note,
      source: row.source,
      property_id: row.property_id,
      property_name: row.property_name,
      unit_id: row.unit_id,
      unit_label: row.unit_label,
      tenant_id: row.tenant_id,
      tenant_name: row.tenant_name,
      raised_by_name: row.raised_by_name,
      assigned_manager_user_id: row.assigned_manager_user_id,
      assigned_manager_name: row.assigned_manager_name,
      assigned_vendor_id: row.assigned_vendor_id,
      assigned_vendor_name: row.assigned_vendor_name,
      requires_quotation: row.requires_quotation,
      is_emergency: row.is_emergency,
      estimated_cost_amount: row.estimated_cost_amount,
      approved_cost_amount: row.approved_cost_amount,
      actual_cost_amount: row.actual_cost_amount,
      currency: row.currency,
      approved_quotation_id: row.approved_quotation_id,
      sla_resolve_due_at: row.sla_resolve_due_at,
      sla_breached: row.sla_breached,
      completed_at: row.completed_at,
      verified_at: row.verified_at,
      closed_at: row.closed_at,
      tenant_rating: row.tenant_rating,
      cancel_reason: row.cancel_reason,
      version: row.version,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (viewer.staff) return request;

    // A tenant never sees money or which quotation won.
    if (viewer.tenantId) {
      return { ...request, estimated_cost_amount: null, approved_cost_amount: null, actual_cost_amount: null, approved_quotation_id: null };
    }

    // A vendor sees their own figures only, and the tenant only after accepting the work.
    const mine = row.assigned_vendor_id === viewer.vendorId;
    const engaged = row.vendor_engaged === true;
    return {
      ...request,
      tenant_id: engaged ? request.tenant_id : null,
      tenant_name: engaged ? request.tenant_name : null,
      raised_by_name: row.source === 'TENANT' && !engaged ? 'Tenant' : request.raised_by_name,
      assigned_vendor_id: mine ? request.assigned_vendor_id : null,
      assigned_vendor_name: mine ? request.assigned_vendor_name : null,
      estimated_cost_amount: null,
      approved_cost_amount: mine ? request.approved_cost_amount : null,
      actual_cost_amount: mine ? request.actual_cost_amount : null,
      approved_quotation_id: mine ? request.approved_quotation_id : null,
      tenant_rating: mine ? request.tenant_rating : null,
    };
  }

  async requests(tx: Tx, viewer: Viewer, where: string[], params: unknown[]): Promise<MaintenanceRequest[]> {
    const rows = await this.requestRows(tx, viewer, where, params, 'ORDER BY mr.created_at DESC, mr.id DESC LIMIT 300');
    return rows.map((row) => this.present(viewer, row));
  }

  async detail(tx: Tx, viewer: Viewer, id: string): Promise<MaintenanceDetail> {
    const params: unknown[] = [id];
    const [row] = await this.requestRows(tx, viewer, ['mr.id = $1'], params);
    if (!row) throw AppError.notFound('Maintenance request');
    const engaged = row.vendor_engaged === true;

    const history = await this.history(tx, viewer, id, engaged);
    const comments = await this.comments(tx, viewer, id, engaged);
    const attachments = (await this.attachments(tx, viewer, [id], new Map([[id, engaged]]))).get(id) ?? [];

    const quotationRequests = viewer.staff
      ? await tx.query<QuotationRequestSummary>(
          `SELECT qr.id, qr.vendor_id, v.business_name AS vendor_name, qr.status, qr.respond_by, qr.responded_at
           FROM quotation_requests qr JOIN vendors v ON v.id = qr.vendor_id
           WHERE qr.maintenance_request_id = $1 ORDER BY qr.created_at, qr.id`,
          [id],
        )
      : [];

    // The work order in force. Tenants never get it; a vendor only their own.
    let workOrder: WorkOrder | null = null;
    if (!viewer.tenantId) {
      const woParams: unknown[] = [id];
      const [found] = await this.workOrders(
        tx,
        viewer,
        [`wo.maintenance_request_id = $1`, `wo.status NOT IN ('DECLINED','CANCELLED')`],
        woParams,
        'ORDER BY wo.created_at DESC, wo.id DESC LIMIT 1',
      );
      workOrder = found ?? null;
    }

    return {
      ...this.present(viewer, row),
      history,
      comments,
      attachments,
      quotation_requests: quotationRequests,
      work_order: workOrder,
      allowed_actions: await this.maintenanceActions(tx, viewer, row, workOrder),
    };
  }

  private async history(tx: Tx, viewer: Viewer, requestId: string, engaged: boolean): Promise<StatusHistoryItem[]> {
    const rows = await tx.query<any>(
      `SELECT h.from_status, h.to_status, h.reason, h.occurred_at, h.actor_user_id, au.full_name AS actor_name, ur.role AS actor_role,
              hv.business_name AS actor_vendor_name, COALESCE(hv.id = mr.assigned_vendor_id, false) AS actor_assigned
       FROM maintenance_status_history h
       JOIN maintenance_requests mr ON mr.id = h.maintenance_request_id
       LEFT JOIN users au ON au.id = h.actor_user_id
       LEFT JOIN user_roles ur ON ur.user_id = h.actor_user_id AND ur.organization_id = app_org()
       LEFT JOIN vendors hv ON hv.user_id = h.actor_user_id AND hv.deleted_at IS NULL
       WHERE h.maintenance_request_id = $1
       ORDER BY h.occurred_at, h.id`,
      [requestId],
    );
    return rows.map((row) => {
      // Reasons can carry internal discussion (why a quotation was rejected, what it cost).
      // Outside the staff, a reason is shown only where it is addressed to that person.
      const publicReason =
        row.to_status === 'CANCELLED' || row.to_status === 'ON_HOLD' || row.to_status === 'VERIFIED' ||
        (row.from_status === 'COMPLETED' && row.to_status === 'WORK_IN_PROGRESS');
      return {
        from_status: row.from_status,
        to_status: row.to_status,
        actor_name: shownName(viewer, { user_id: row.actor_user_id, role: row.actor_role, name: row.actor_name, vendor_name: row.actor_vendor_name, assigned: row.actor_assigned }, engaged),
        reason: viewer.staff || publicReason || row.actor_user_id === viewer.auth.userId ? row.reason : null,
        occurred_at: row.occurred_at,
      };
    });
  }

  /**
   * Comments the caller may read. Tenants: ALL and their own thread. Vendors: ALL and the vendor
   * thread, but never what another vendor wrote, so invited vendors cannot read each other.
   */
  async comments(tx: Tx, viewer: Viewer, requestId: string, engaged: boolean, onlyId?: string): Promise<MaintenanceComment[]> {
    const rows = await tx.query<any>(
      `SELECT c.id, c.author_user_id, cu.full_name AS author_name, ur.role AS author_role, cv.business_name AS author_vendor_name,
              c.visibility, c.body, c.created_at, COALESCE(cv.id = mr.assigned_vendor_id, false) AS author_assigned
       FROM maintenance_comments c
       JOIN maintenance_requests mr ON mr.id = c.maintenance_request_id
       JOIN users cu ON cu.id = c.author_user_id
       LEFT JOIN user_roles ur ON ur.user_id = c.author_user_id AND ur.organization_id = app_org()
       LEFT JOIN vendors cv ON cv.user_id = c.author_user_id AND cv.deleted_at IS NULL
       WHERE c.maintenance_request_id = $1 AND ($2::uuid IS NULL OR c.id = $2)
       ORDER BY c.created_at, c.id`,
      [requestId, onlyId ?? null],
    );
    return rows
      .filter((row) => {
        if (viewer.staff) return true;
        if (viewer.tenantId) return row.visibility === 'ALL' || row.visibility === 'TENANT_THREAD';
        return (
          (row.visibility === 'ALL' || row.visibility === 'VENDOR_THREAD') &&
          (row.author_role !== 'VENDOR' || row.author_user_id === viewer.auth.userId)
        );
      })
      .map((row) => ({
        id: row.id,
        author_name:
          shownName(viewer, { user_id: row.author_user_id, role: row.author_role, name: row.author_name, vendor_name: row.author_vendor_name, assigned: row.author_assigned }, engaged) ?? 'Unknown',
        author_role: row.author_role,
        visibility: row.visibility,
        body: row.body,
        created_at: row.created_at,
      }));
  }

  /**
   * Attachments by request. Invoice documents stay with the staff, except that a vendor sees an
   * invoice they uploaded themselves. A vendor never sees what another vendor uploaded.
   */
  async attachments(tx: Tx, viewer: Viewer, requestIds: string[], engaged: Map<string, boolean>, onlyId?: string): Promise<Map<string, MaintenanceAttachment[]>> {
    const result = new Map<string, MaintenanceAttachment[]>();
    if (requestIds.length === 0) return result;
    const rows = await tx.query<any>(
      `SELECT a.id, a.maintenance_request_id, a.stage, a.caption, a.created_at, a.uploaded_by,
              f.id AS file_id, f.original_name, f.mime_type, f.size_bytes, f.kind, f.status AS file_status,
              uu.full_name AS uploader_name, ur.role AS uploader_role, uv.business_name AS uploader_vendor_name,
              COALESCE(uv.id = mr.assigned_vendor_id, false) AS uploader_assigned
       FROM maintenance_attachments a
       JOIN maintenance_requests mr ON mr.id = a.maintenance_request_id
       JOIN files f ON f.id = a.file_id
       JOIN users uu ON uu.id = a.uploaded_by
       LEFT JOIN user_roles ur ON ur.user_id = a.uploaded_by AND ur.organization_id = app_org()
       LEFT JOIN vendors uv ON uv.user_id = a.uploaded_by AND uv.deleted_at IS NULL
       WHERE a.maintenance_request_id = ANY($1::uuid[]) AND ($2::uuid IS NULL OR a.id = $2)
       ORDER BY a.created_at, a.id`,
      [requestIds, onlyId ?? null],
    );
    for (const row of rows) {
      if (!viewer.staff && row.stage === 'INVOICE' && (viewer.tenantId || row.uploaded_by !== viewer.auth.userId)) continue;
      // Invited vendors must not see each other's material, so a vendor gets no other vendor's uploads.
      if (viewer.vendorId && row.uploader_role === 'VENDOR' && row.uploaded_by !== viewer.auth.userId) continue;
      const item: MaintenanceAttachment = {
        id: row.id,
        file: { id: row.file_id, original_name: row.original_name, mime_type: row.mime_type, size_bytes: row.size_bytes, kind: row.kind, status: row.file_status },
        stage: row.stage,
        caption: row.caption,
        uploaded_by_name:
          shownName(
            viewer,
            { user_id: row.uploaded_by, role: row.uploader_role, name: row.uploader_name, vendor_name: row.uploader_vendor_name, assigned: row.uploader_assigned },
            engaged.get(row.maintenance_request_id) ?? false,
          ) ?? 'Unknown',
        created_at: row.created_at,
      };
      const bucket = result.get(row.maintenance_request_id);
      if (bucket) bucket.push(item);
      else result.set(row.maintenance_request_id, [item]);
    }
    return result;
  }

  /**
   * What the caller's next call may do. The same conditions are enforced again by the services;
   * this list only saves the client from offering a button that would be refused.
   */
  private async maintenanceActions(tx: Tx, viewer: Viewer, row: any, workOrder: WorkOrder | null): Promise<MaintenanceAction[]> {
    const status: MaintenanceDetail['status'] = row.status;
    const actions: MaintenanceAction[] = [];
    const isRaiser = row.raised_by_user_id === viewer.auth.userId;

    if (viewer.staff) {
      const wo = workOrder?.status ?? null;
      if (status === 'CREATED') actions.push('edit', 'triage');
      if (status === 'TRIAGED' || (status === 'ASSIGNED' && !wo)) actions.push('assign');
      if ((status === 'ASSIGNED' && !wo) || status === 'QUOTATION_REQUIRED' || status === 'QUOTATION_RECEIVED') actions.push('request_quotations');

      if (status === 'QUOTATION_RECEIVED' || status === 'OWNER_APPROVAL') {
        const settings = await orgSettings(tx);
        const today = await orgToday(tx);
        const live = await tx.query<{ total_amount: number; valid_until: string }>(
          `SELECT total_amount, valid_until FROM quotations WHERE maintenance_request_id = $1 AND status IN ('SUBMITTED','RECOMMENDED')`,
          [row.id],
        );
        const approvable = live.filter((q) => q.valid_until >= today);
        const enough = live.length >= settings.quotation_min_count;
        if (status === 'QUOTATION_RECEIVED' && enough) actions.push('submit_for_approval');
        if (viewer.owner) {
          if (approvable.length > 0) actions.push('approve');
          if (status === 'OWNER_APPROVAL') actions.push('reject');
        } else if (status === 'QUOTATION_RECEIVED' && enough && approvable.some((q) => q.total_amount <= settings.manager_approval_limit_amount)) {
          actions.push('approve');
        }
      }

      // Work without a work order is work the organization does itself.
      if (wo ? includes(['ACCEPTED', 'SCHEDULED', 'REWORK'] as const, wo) && includes(['ASSIGNED', 'APPROVED', 'WORK_IN_PROGRESS'] as const, status) : status === 'ASSIGNED') {
        actions.push('start');
      }
      if (status === 'WORK_IN_PROGRESS' && (!wo || wo === 'IN_PROGRESS')) actions.push('complete', 'hold');
      if (status === 'ON_HOLD') actions.push('resume');
      if (status === 'COMPLETED') actions.push('verify', 'reopen');
      if (status === 'VERIFIED' && !workOrder?.variations.some((v) => v.status === 'REQUESTED')) actions.push('close');
      if (MAINTENANCE_TRANSITIONS[status].includes('CANCELLED')) actions.push('cancel');
    } else if (viewer.tenantId) {
      if (status === 'CREATED' && isRaiser) actions.push('edit', 'cancel');
      if (status === 'COMPLETED') actions.push('verify', 'reopen');
    }

    actions.push('comment');
    if (status !== 'CLOSED' && status !== 'CANCELLED') actions.push('attach');
    return actions;
  }

  // -- Work orders ----------------------------------------------------------------------------------

  /** SQL condition on `wo`/`mr` for the work orders the caller may see. Tenants see none. */
  workOrderScope(viewer: Viewer, params: unknown[]): string {
    if (viewer.staff) return this.access.propertyFilter(viewer.auth, 'mr.property_id', params);
    if (viewer.vendorId) {
      params.push(viewer.vendorId);
      return `wo.vendor_id = $${params.length}`;
    }
    return 'FALSE';
  }

  async workOrders(tx: Tx, viewer: Viewer, where: string[], params: unknown[], tail = 'ORDER BY wo.created_at DESC, wo.id DESC LIMIT 300'): Promise<WorkOrder[]> {
    const scope = this.workOrderScope(viewer, params);
    const rows = await tx.query<any>(`${WORK_ORDER_SQL} WHERE ${[scope, ...where].join(' AND ')} ${tail}`, params);
    if (rows.length === 0) return [];

    const variations = new Map<string, WorkOrderVariation[]>();
    const variationRows = await tx.query<WorkOrderVariation & { work_order_id: string }>(
      `SELECT id, work_order_id, amount, reason, status, decision_note, created_at
       FROM work_order_variations WHERE work_order_id = ANY($1::uuid[]) ORDER BY created_at, id`,
      [rows.map((row) => row.id)],
    );
    for (const { work_order_id: workOrderId, ...variation } of variationRows) {
      const bucket = variations.get(workOrderId);
      if (bucket) bucket.push(variation);
      else variations.set(workOrderId, [variation]);
    }

    const engaged = new Map<string, boolean>(rows.map((row) => [row.maintenance_request_id, includes(ENGAGED_WORK_ORDERS, row.status)]));
    const attachments = await this.attachments(tx, viewer, [...new Set(rows.map((row) => row.maintenance_request_id as string))], engaged);

    return rows.map((row) => {
      // Where the job is and whom to ask for access: for staff always, for the vendor once accepted.
      const showSite = viewer.staff || includes(ENGAGED_WORK_ORDERS, row.status);
      const own = variations.get(row.id) ?? [];
      const workOrder: WorkOrder = {
        id: row.id,
        work_order_no: row.work_order_no,
        maintenance_request_id: row.maintenance_request_id,
        reference_no: row.reference_no,
        title: row.title,
        category: row.category,
        priority: row.priority,
        property_name: row.property_name,
        unit_label: row.unit_label,
        address: showSite ? row.address : null,
        site_contact_name: showSite ? row.site_contact_name : null,
        site_contact_phone: showSite ? row.site_contact_phone : null,
        quotation_id: row.quotation_id,
        vendor_id: row.vendor_id,
        vendor_name: row.vendor_name,
        status: row.status,
        scope: row.scope,
        approved_amount: row.approved_amount,
        variation_amount: row.variation_amount,
        actual_amount: row.actual_amount,
        currency: row.currency,
        respond_by: row.respond_by,
        scheduled_start_at: row.scheduled_start_at,
        started_at: row.started_at,
        completed_at: row.completed_at,
        completion_note: row.completion_note,
        verified_at: row.verified_at,
        closed_at: row.closed_at,
        warranty_until: row.warranty_until,
        vendor_invoice_no: row.vendor_invoice_no,
        payment_status: row.payment_status,
        paid_amount: row.paid_amount,
        variations: own,
        attachments: attachments.get(row.maintenance_request_id) ?? [],
        allowed_actions: this.workOrderActions(viewer, row, own),
        version: row.version,
        created_at: row.created_at,
      };
      return workOrder;
    });
  }

  async workOrder(tx: Tx, viewer: Viewer, id: string): Promise<WorkOrder> {
    const [row] = await this.workOrders(tx, viewer, ['wo.id = $1'], [id]);
    if (!row) throw AppError.notFound('Work order');
    return row;
  }

  private workOrderActions(viewer: Viewer, row: any, variations: WorkOrderVariation[]): WorkOrderAction[] {
    const status: WorkOrder['status'] = row.status;
    if (viewer.vendorId) {
      if (row.vendor_id !== viewer.vendorId) return [];
      switch (status) {
        case 'ISSUED':
          return ['accept', 'decline'];
        case 'ACCEPTED':
        case 'SCHEDULED':
          return ['schedule', 'start'];
        case 'REWORK':
          return ['start'];
        case 'IN_PROGRESS':
          return ['complete', 'request_variation'];
        case 'ON_HOLD':
          return ['request_variation'];
        default:
          return [];
      }
    }
    if (!viewer.staff) return [];
    // Starting and completing on the vendor's behalf go through the maintenance request.
    const actions: WorkOrderAction[] = [];
    if (variations.some((v) => v.status === 'REQUESTED') && !includes(['DECLINED', 'CANCELLED', 'CLOSED'] as const, status)) actions.push('decide_variation');
    const payable = row.actual_amount ?? row.approved_amount + row.variation_amount;
    if ((status === 'VERIFIED' || status === 'CLOSED') && row.paid_amount < payable) actions.push('record_payment');
    return actions;
  }

  // -- Quotations -----------------------------------------------------------------------------------

  /**
   * Quotations matching `where`, for a caller already known to be allowed to see them.
   * A vendor is never told what the staff wrote about the choice between vendors.
   */
  async quotations(tx: Tx, viewer: Viewer, where: string[], params: unknown[], tail = 'ORDER BY q.submitted_at NULLS LAST, q.quotation_no'): Promise<Quotation[]> {
    const rows = await tx.query<any>(`${QUOTATION_SQL} WHERE ${where.join(' AND ')} ${tail}`, params);
    if (rows.length === 0) return [];
    const items = new Map<string, QuotationItem[]>();
    const itemRows = await tx.query<QuotationItem & { quotation_id: string }>(
      `SELECT quotation_id, line_no, item_type, description, quantity, unit, unit_price_amount, tax_rate_bp, line_total_amount
       FROM quotation_items WHERE quotation_id = ANY($1::uuid[]) ORDER BY quotation_id, line_no`,
      [rows.map((row) => row.id)],
    );
    for (const { quotation_id: quotationId, ...item } of itemRows) {
      const bucket = items.get(quotationId);
      if (bucket) bucket.push(item);
      else items.set(quotationId, [item]);
    }
    return rows.map((row) => ({
      id: row.id,
      quotation_no: row.quotation_no,
      quotation_request_id: row.quotation_request_id,
      maintenance_request_id: row.maintenance_request_id,
      vendor_id: row.vendor_id,
      vendor_name: row.vendor_name,
      vendor_rating_avg: row.vendor_rating_avg,
      vendor_jobs_completed: row.vendor_jobs_completed,
      revision: row.revision,
      // A vendor is not told that the manager recommended their quotation: the decision is still open.
      status: viewer.vendorId && row.status === 'RECOMMENDED' ? 'SUBMITTED' : row.status,
      material_amount: row.material_amount,
      labour_amount: row.labour_amount,
      other_amount: row.other_amount,
      discount_amount: row.discount_amount,
      tax_amount: row.tax_amount,
      total_amount: row.total_amount,
      currency: row.currency,
      estimated_days: row.estimated_days,
      warranty_days: row.warranty_days,
      valid_until: row.valid_until,
      notes: row.notes,
      submitted_at: row.submitted_at,
      recommendation_note: viewer.staff ? row.recommendation_note : null,
      decision_reason: viewer.staff || row.decided_by === viewer.auth.userId ? row.decision_reason : null,
      items: items.get(row.id) ?? [],
      version: row.version,
    }));
  }

  /**
   * One quotation. A vendor gets only their own (anything else is 404). Staff get it once it has
   * been submitted: a draft is the vendor's private working copy.
   */
  async quotation(tx: Tx, viewer: Viewer, id: string): Promise<Quotation> {
    const params: unknown[] = [id];
    const where = ['q.id = $1'];
    if (viewer.vendorId) {
      params.push(viewer.vendorId);
      where.push(`q.vendor_id = $${params.length}`);
    } else if (viewer.staff) {
      where.push(`q.status <> 'DRAFT'`, this.access.propertyFilter(viewer.auth, 'mr.property_id', params));
    } else {
      where.push('FALSE');
    }
    const [row] = await this.quotations(tx, viewer, where, params);
    if (!row) throw AppError.notFound('Quotation');
    return row;
  }

  /**
   * The side-by-side view for staff. The three markers state facts about the quotations still in
   * the running; nothing here selects one, and the list is in order of arrival, not of price.
   */
  async comparison(tx: Tx, viewer: Viewer, requestId: string, settings: OrgSettings): Promise<QuotationComparison> {
    const quotations = await this.quotations(
      tx,
      viewer,
      ['q.maintenance_request_id = $1', `q.status IN ('SUBMITTED','RECOMMENDED','APPROVED','NOT_SELECTED','REJECTED')`],
      [requestId],
      'ORDER BY q.submitted_at, q.quotation_no',
    );
    const running = quotations.filter((q) => q.status === 'SUBMITTED' || q.status === 'RECOMMENDED' || q.status === 'APPROVED');
    // Ties go to the quotation that arrived first (the list is in arrival order).
    const best = (better: (a: Quotation, b: Quotation) => boolean, eligible = running): string | null =>
      eligible.reduce<Quotation | null>((winner, q) => (winner === null || better(q, winner) ? q : winner), null)?.id ?? null;
    const requested = await tx.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM quotation_requests WHERE maintenance_request_id = $1 AND status <> 'CANCELLED'`,
      [requestId],
    );
    return {
      quotations,
      lowest_total_id: best((a, b) => a.total_amount < b.total_amount),
      fastest_id: best((a, b) => a.estimated_days < b.estimated_days),
      longest_warranty_id: best(
        (a, b) => (a.warranty_days ?? 0) > (b.warranty_days ?? 0),
        running.filter((q) => (q.warranty_days ?? 0) > 0),
      ),
      recommended_id: quotations.find((q) => q.status === 'RECOMMENDED')?.id ?? null,
      approved_id: quotations.find((q) => q.status === 'APPROVED')?.id ?? null,
      min_required: settings.quotation_min_count,
      received: quotations.length,
      requested: requested?.n ?? 0,
      manager_approval_limit_amount: settings.manager_approval_limit_amount,
    };
  }

  // -- Quotation requests, as the vendor sees them ------------------------------------------------------

  async vendorRequests(tx: Tx, viewer: Viewer, where: string[], params: unknown[]): Promise<VendorQuotationRequest[]> {
    if (!viewer.vendorId) return [];
    params.push(viewer.vendorId);
    const rows = await tx.query<any>(
      `${VENDOR_REQUEST_SQL} WHERE ${[`qr.vendor_id = $${params.length}`, ...where].join(' AND ')} ORDER BY qr.created_at DESC, qr.id DESC LIMIT 300`,
      params,
    );
    if (rows.length === 0) return [];

    // The vendor's latest revision for each request.
    const latest = await this.quotations(
      tx,
      viewer,
      [
        'q.quotation_request_id = ANY($1::uuid[])',
        'q.revision = (SELECT max(q2.revision) FROM quotations q2 WHERE q2.quotation_request_id = q.quotation_request_id)',
      ],
      [rows.map((row) => row.id)],
    );
    const byRequest = new Map(latest.map((q) => [q.quotation_request_id, q]));
    const requestIds = [...new Set(rows.map((row) => row.maintenance_request_id as string))];
    const attachments = await this.attachments(tx, viewer, requestIds, new Map());

    return rows.map((row) => ({
      id: row.id,
      maintenance_request_id: row.maintenance_request_id,
      reference_no: row.reference_no,
      title: row.title,
      description: row.description,
      category: row.category,
      priority: row.priority,
      property_name: row.property_name,
      locality: row.locality,
      city: row.city,
      unit_label: row.unit_label,
      scope_note: row.scope_note,
      respond_by: row.respond_by,
      status: row.status,
      quotation: byRequest.get(row.id) ?? null,
      attachments: attachments.get(row.maintenance_request_id) ?? [],
    }));
  }

  async vendorRequest(tx: Tx, viewer: Viewer, id: string): Promise<VendorQuotationRequest> {
    const [row] = await this.vendorRequests(tx, viewer, ['qr.id = $1'], [id]);
    if (!row) throw AppError.notFound('Quotation request');
    return row;
  }
}
