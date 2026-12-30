import { Controller, Get, Module } from '@nestjs/common';
import type { ApprovalItem, Invoice, Lease, MaintenanceRequest, ManagerDashboard, ManagerTask, MonthlyCollection, OwnerDashboard, Payment, TenantDashboard } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { one } from '../../shared/http.js';
import { Access, rupees } from '../../shared/kernel.js';
import { todayIn } from '../../shared/sql.js';
import { PAYMENT_SELECT } from '../rent/payment.sql.js';
import { INVOICE_SELECT } from '../rent/rent.service.js';
import { LEASE_SELECT } from '../tenancy/lease.controller.js';

const OPEN_REQUEST = `mr.status NOT IN ('CLOSED','CANCELLED')`;

/** A tenant's view of a maintenance request: no cost figures, no quotation. */
const TENANT_REQUEST_SELECT = `
  SELECT mr.id, mr.reference_no, mr.status, mr.priority, mr.category, mr.title, mr.description, mr.location_note, mr.source,
         mr.property_id, p.name AS property_name, mr.unit_id,
         CASE WHEN u.id IS NULL THEN NULL ELSE p.name || ' / ' || u.unit_number END AS unit_label,
         mr.tenant_id, t.full_name AS tenant_name, ru.full_name AS raised_by_name, mr.assigned_manager_user_id,
         mu.full_name AS assigned_manager_name, mr.assigned_vendor_id, v.business_name AS assigned_vendor_name,
         mr.requires_quotation, mr.is_emergency, NULL::bigint AS estimated_cost_amount, NULL::bigint AS approved_cost_amount,
         NULL::bigint AS actual_cost_amount, mr.currency, NULL::uuid AS approved_quotation_id, mr.sla_resolve_due_at,
         mr.sla_breached, mr.completed_at, mr.verified_at, mr.closed_at, mr.tenant_rating, mr.cancel_reason, mr.version,
         mr.created_at, mr.updated_at
  FROM maintenance_requests mr
  JOIN properties p ON p.id = mr.property_id
  LEFT JOIN units u ON u.id = mr.unit_id
  LEFT JOIN tenants t ON t.id = mr.tenant_id
  JOIN users ru ON ru.id = mr.raised_by_user_id
  LEFT JOIN users mu ON mu.id = mr.assigned_manager_user_id
  LEFT JOIN vendors v ON v.id = mr.assigned_vendor_id`;

@Controller('dashboards')
export class DashboardController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
  ) {}

  private async currency(tx: Tx): Promise<{ currency: string; today: string }> {
    const org = await tx.one<{ currency: string; timezone: string }>('SELECT currency, timezone FROM organizations WHERE id = app_org()');
    return { currency: org?.currency ?? 'INR', today: todayIn(org?.timezone) };
  }

  /** Counts shared by the owner and manager dashboards, limited to the caller's properties. */
  private async portfolio(tx: Tx, auth: AuthContext) {
    const params: unknown[] = [];
    const filter = this.access.propertyFilter(auth, 'p.id', params);
    const row = await tx.one<any>(
      `SELECT count(DISTINCT p.id)::int AS properties_count,
              count(u.id)::int AS units_count,
              count(u.id) FILTER (WHERE u.occupancy_status IN ('OCCUPIED','NOTICE'))::int AS occupied_units_count,
              count(u.id) FILTER (WHERE u.occupancy_status = 'VACANT')::int AS vacant_units_count
       FROM properties p LEFT JOIN units u ON u.property_id = p.id AND u.deleted_at IS NULL
       WHERE p.deleted_at IS NULL AND p.status <> 'ARCHIVED' AND ${filter}`,
      params,
    );
    const overdueParams: unknown[] = [];
    const overdue = await tx.one<any>(
      `SELECT count(*)::int AS overdue_invoices_count, COALESCE(sum(i.total_amount - i.amount_paid), 0)::bigint AS overdue_amount
       FROM invoices i JOIN units u ON u.id = i.unit_id
       WHERE i.status = 'OVERDUE' AND ${this.access.propertyFilter(auth, 'u.property_id', overdueParams)}`,
      overdueParams,
    );
    const requestParams: unknown[] = [];
    const requests = await tx.one<any>(
      `SELECT count(*) FILTER (WHERE ${OPEN_REQUEST})::int AS open_maintenance_count,
              count(*) FILTER (WHERE mr.status = 'CREATED')::int AS untriaged_count,
              count(*) FILTER (WHERE mr.status = 'QUOTATION_REQUIRED')::int AS awaiting_quotations_count,
              count(*) FILTER (WHERE mr.status = 'OWNER_APPROVAL')::int AS pending_approvals_count,
              count(*) FILTER (WHERE mr.status = 'COMPLETED')::int AS to_verify_count,
              count(*) FILTER (WHERE mr.sla_breached AND ${OPEN_REQUEST})::int AS sla_breached_count
       FROM maintenance_requests mr WHERE ${this.access.propertyFilter(auth, 'mr.property_id', requestParams)}`,
      requestParams,
    );
    return { ...row, ...overdue, ...requests };
  }

  @Get('owner')
  @Roles('OWNER', 'ADMIN')
  async owner(@Auth() auth: AuthContext) {
    const result = await this.db.tx(auth, async (tx): Promise<OwnerDashboard> => {
      const { currency, today } = await this.currency(tx);
      const totals = await this.portfolio(tx, auth);
      const month = today.slice(0, 7);

      const rent = await tx.one<any>(
        `SELECT COALESCE(sum(total_amount), 0)::bigint AS billed, COALESCE(sum(amount_paid), 0)::bigint AS collected
         FROM invoices WHERE type = 'RENT' AND status NOT IN ('VOID','DRAFT') AND to_char(due_date, 'YYYY-MM') = $1`,
        [month],
      );
      const expenses = await tx.one<any>(
        `SELECT COALESCE(sum(total_amount), 0)::bigint AS total FROM expenses
         WHERE status NOT IN ('VOID','REJECTED','DRAFT') AND to_char(expense_date, 'YYYY-MM') = $1`,
        [month],
      );
      const approvals = await tx.query<ApprovalItem>(
        `SELECT mr.id AS maintenance_request_id, mr.reference_no, mr.title, p.name AS property_name,
                CASE WHEN u.id IS NULL THEN NULL ELSE p.name || ' / ' || u.unit_number END AS unit_label, mr.priority,
                v.business_name AS recommended_vendor_name, q.total_amount AS recommended_total_amount,
                (SELECT count(*)::int FROM quotations q2 WHERE q2.maintenance_request_id = mr.id AND q2.status IN ('SUBMITTED','RECOMMENDED')) AS quotations_count,
                mr.updated_at AS waiting_since
         FROM maintenance_requests mr
         JOIN properties p ON p.id = mr.property_id
         LEFT JOIN units u ON u.id = mr.unit_id
         LEFT JOIN quotations q ON q.maintenance_request_id = mr.id AND q.status = 'RECOMMENDED'
         LEFT JOIN vendors v ON v.id = q.vendor_id
         WHERE mr.status = 'OWNER_APPROVAL'
         ORDER BY mr.updated_at LIMIT 50`,
      );
      const recentPayments = await tx.query<Payment>(
        `${PAYMENT_SELECT} AND pay.status IN ('CAPTURED','PARTIALLY_REFUNDED') ORDER BY pay.captured_at DESC LIMIT 8`,
      );
      const byMonth = await tx.query<MonthlyCollection>(
        `WITH months AS (
           SELECT to_char(d, 'YYYY-MM') AS month
           FROM generate_series(date_trunc('month', $1::date) - interval '5 months', date_trunc('month', $1::date), interval '1 month') d)
         SELECT m.month,
                COALESCE((SELECT sum(i.total_amount) FROM invoices i
                          WHERE i.type = 'RENT' AND i.status NOT IN ('VOID','DRAFT') AND to_char(i.due_date, 'YYYY-MM') = m.month), 0)::bigint AS billed_amount,
                COALESCE((SELECT sum(pay.amount - pay.refunded_amount) FROM payments pay
                          WHERE pay.status IN ('CAPTURED','PARTIALLY_REFUNDED')
                            AND to_char(COALESCE(pay.paid_on, pay.captured_at::date), 'YYYY-MM') = m.month), 0)::bigint AS collected_amount
         FROM months m ORDER BY m.month`,
        [today],
      );
      return {
        properties_count: totals.properties_count,
        units_count: totals.units_count,
        occupied_units_count: totals.occupied_units_count,
        vacant_units_count: totals.vacant_units_count,
        rent_billed_amount: rent.billed,
        rent_collected_amount: rent.collected,
        rent_pending_amount: rent.billed - rent.collected,
        overdue_amount: totals.overdue_amount,
        overdue_invoices_count: totals.overdue_invoices_count,
        open_maintenance_count: totals.open_maintenance_count,
        pending_approvals_count: totals.pending_approvals_count,
        expenses_month_amount: expenses.total,
        currency,
        approvals,
        recent_payments: recentPayments,
        collection_by_month: byMonth,
      };
    });
    return one(result);
  }

  @Get('manager')
  @Roles('PROPERTY_MANAGER')
  async manager(@Auth() auth: AuthContext) {
    const result = await this.db.tx(auth, async (tx): Promise<ManagerDashboard> => {
      const { currency } = await this.currency(tx);
      const totals = await this.portfolio(tx, auth);

      const requestParams: unknown[] = [];
      const requestFilter = this.access.propertyFilter(auth, 'mr.property_id', requestParams);
      const requests = await tx.query<any>(
        `SELECT mr.id, mr.reference_no, mr.title, mr.status, mr.priority, mr.sla_resolve_due_at, p.name AS property_name
         FROM maintenance_requests mr JOIN properties p ON p.id = mr.property_id
         WHERE mr.status IN ('CREATED','TRIAGED','QUOTATION_REQUIRED','QUOTATION_RECEIVED','COMPLETED','VERIFIED') AND ${requestFilter}
         ORDER BY mr.priority NULLS FIRST, mr.created_at LIMIT 40`,
        requestParams,
      );
      const kinds: Record<string, { kind: ManagerTask['kind']; verb: string }> = {
        CREATED: { kind: 'TRIAGE', verb: 'Triage' },
        TRIAGED: { kind: 'ASSIGN', verb: 'Assign' },
        QUOTATION_REQUIRED: { kind: 'CHASE_QUOTATIONS', verb: 'Waiting for quotations on' },
        QUOTATION_RECEIVED: { kind: 'REVIEW_QUOTATIONS', verb: 'Review quotations for' },
        COMPLETED: { kind: 'VERIFY_WORK', verb: 'Confirm completed work on' },
        VERIFIED: { kind: 'CLOSE_REQUEST', verb: 'Record the final cost and close' },
      };
      const tasks: ManagerTask[] = requests.map((row) => ({
        kind: kinds[row.status].kind,
        title: `${kinds[row.status].verb} ${row.reference_no}`,
        detail: `${row.title} at ${row.property_name}`,
        entity_type: 'MAINTENANCE_REQUEST',
        entity_id: row.id,
        priority: row.priority,
        due_at: row.sla_resolve_due_at,
      }));

      const invoiceParams: unknown[] = [];
      const invoiceFilter = this.access.propertyFilter(auth, 'u.property_id', invoiceParams);
      const overdue = await tx.query<any>(
        `SELECT i.id, i.invoice_no, i.total_amount - i.amount_paid AS balance, t.full_name AS tenant_name, p.name || ' / ' || u.unit_number AS unit_label
         FROM invoices i JOIN units u ON u.id = i.unit_id JOIN properties p ON p.id = u.property_id JOIN tenants t ON t.id = i.tenant_id
         WHERE i.status = 'OVERDUE' AND ${invoiceFilter} ORDER BY i.due_date LIMIT 20`,
        invoiceParams,
      );
      for (const row of overdue) {
        tasks.push({
          kind: 'OVERDUE_RENT',
          title: `Follow up overdue rent ${row.invoice_no}`,
          detail: `${row.tenant_name}, ${row.unit_label}: ${rupees(row.balance)} outstanding`,
          entity_type: 'INVOICE',
          entity_id: row.id,
          priority: null,
          due_at: null,
        });
      }
      const applicants = await tx.query<any>(`SELECT id, reference_no, full_name FROM tenants WHERE status = 'VERIFICATION' AND deleted_at IS NULL ORDER BY updated_at LIMIT 20`);
      for (const row of applicants) {
        tasks.push({
          kind: 'TENANT_VERIFICATION',
          title: `Verify tenant application ${row.reference_no}`,
          detail: row.full_name,
          entity_type: 'TENANT',
          entity_id: row.id,
          priority: null,
          due_at: null,
        });
      }
      return {
        properties_count: totals.properties_count,
        units_count: totals.units_count,
        occupied_units_count: totals.occupied_units_count,
        open_maintenance_count: totals.open_maintenance_count,
        untriaged_count: totals.untriaged_count,
        awaiting_quotations_count: totals.awaiting_quotations_count,
        sla_breached_count: totals.sla_breached_count,
        to_verify_count: totals.to_verify_count,
        overdue_invoices_count: totals.overdue_invoices_count,
        overdue_amount: totals.overdue_amount,
        currency,
        tasks,
      };
    });
    return one(result);
  }

  @Get('tenant')
  @Roles('TENANT')
  async tenant(@Auth() auth: AuthContext) {
    const result = await this.db.tx(auth, async (tx): Promise<TenantDashboard> => {
      const { currency } = await this.currency(tx);
      const tenant = await this.access.tenantOf(tx, auth);
      const lease = await tx.one<Lease>(
        `${LEASE_SELECT} AND l.primary_tenant_id = $1 AND l.status IN ('PENDING_SIGNATURE','SIGNED','ACTIVE','NOTICE_PERIOD','EXPIRED')
         ORDER BY (l.status IN ('ACTIVE','NOTICE_PERIOD')) DESC, l.start_date DESC LIMIT 1`,
        [tenant.id],
      );
      const unpaid = await tx.query<Invoice>(
        `${INVOICE_SELECT} AND i.tenant_id = $1 AND i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') ORDER BY i.due_date, i.invoice_no`,
        [tenant.id],
      );
      const openRequests = await tx.query<MaintenanceRequest>(
        `${TENANT_REQUEST_SELECT} WHERE mr.tenant_id = $1 AND ${OPEN_REQUEST} ORDER BY mr.created_at DESC LIMIT 10`,
        [tenant.id],
      );
      const recentPayments = await tx.query<Payment>(`${PAYMENT_SELECT} AND pay.payer_tenant_id = $1 ORDER BY pay.created_at DESC LIMIT 5`, [tenant.id]);
      return {
        lease: lease ? { ...lease, allowed_actions: [] } : null,
        next_invoice: unpaid[0] ?? null,
        outstanding_amount: unpaid.reduce((sum, invoice) => sum + invoice.balance_amount, 0),
        currency,
        open_requests: openRequests,
        recent_payments: recentPayments,
      };
    });
    return one(result);
  }
}

@Module({ controllers: [DashboardController] })
export class DashboardModule {}
