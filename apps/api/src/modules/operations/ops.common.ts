import type { MaintenanceStatus, QuotationStatus, Role, WorkOrderStatus } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { AppError } from '../../shared/errors.js';
import type { Actor } from '../../shared/kernel.js';
import { z, zText } from '../../shared/validation.js';

// ---------------------------------------------------------------------------------------------
// Fixed lists
// ---------------------------------------------------------------------------------------------

export const CATEGORIES = ['PLUMBING', 'ELECTRICAL', 'AC', 'APPLIANCE', 'WATER_LEAKAGE', 'CIVIL', 'PAINTING', 'CLEANING', 'OTHER'] as const;
export const PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export const MAINTENANCE_STATUSES = [
  'CREATED', 'TRIAGED', 'ASSIGNED', 'QUOTATION_REQUIRED', 'QUOTATION_RECEIVED', 'OWNER_APPROVAL', 'APPROVED',
  'WORK_IN_PROGRESS', 'COMPLETED', 'VERIFIED', 'CLOSED', 'ON_HOLD', 'CANCELLED',
] as const;
export const WORK_ORDER_STATUSES = [
  'ISSUED', 'ACCEPTED', 'DECLINED', 'SCHEDULED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'REWORK', 'VERIFIED', 'CLOSED', 'CANCELLED',
] as const;
export const QUOTATION_REQUEST_STATUSES = ['SENT', 'VIEWED', 'DECLINED', 'QUOTED', 'EXPIRED', 'CANCELLED'] as const;
export const ATTACHMENT_STAGES = ['REPORTED', 'BEFORE', 'DURING', 'AFTER', 'INVOICE', 'OTHER'] as const;
export const COMMENT_VISIBILITIES = ['ALL', 'INTERNAL', 'TENANT_THREAD', 'VENDOR_THREAD', 'OWNER_THREAD'] as const;
export const EXPENSE_CATEGORIES = ['MAINTENANCE', 'REPAIR', 'PROPERTY_TAX', 'UTILITY', 'VENDOR_PAYMENT', 'MANAGEMENT_FEE', 'INSURANCE', 'OTHER'] as const;

// ---------------------------------------------------------------------------------------------
// State machines (specification section 21). A move that is not listed here is refused with 409.
// ---------------------------------------------------------------------------------------------

export const MAINTENANCE_TRANSITIONS: Record<MaintenanceStatus, MaintenanceStatus[]> = {
  CREATED: ['TRIAGED', 'CANCELLED'],
  TRIAGED: ['ASSIGNED', 'CANCELLED'],
  ASSIGNED: ['QUOTATION_REQUIRED', 'OWNER_APPROVAL', 'WORK_IN_PROGRESS', 'CANCELLED'],
  QUOTATION_REQUIRED: ['QUOTATION_RECEIVED', 'ASSIGNED', 'CANCELLED'],
  QUOTATION_RECEIVED: ['OWNER_APPROVAL', 'APPROVED', 'QUOTATION_REQUIRED', 'CANCELLED'],
  OWNER_APPROVAL: ['APPROVED', 'QUOTATION_REQUIRED', 'CANCELLED'],
  APPROVED: ['WORK_IN_PROGRESS', 'QUOTATION_RECEIVED', 'CANCELLED'],
  WORK_IN_PROGRESS: ['COMPLETED', 'ON_HOLD'],
  ON_HOLD: ['WORK_IN_PROGRESS', 'CANCELLED'],
  COMPLETED: ['VERIFIED', 'WORK_IN_PROGRESS'],
  VERIFIED: ['CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};

export const QUOTATION_TRANSITIONS: Record<QuotationStatus, QuotationStatus[]> = {
  DRAFT: ['SUBMITTED', 'EXPIRED'],
  SUBMITTED: ['SUPERSEDED', 'RECOMMENDED', 'WITHDRAWN', 'APPROVED', 'NOT_SELECTED', 'REJECTED', 'EXPIRED'],
  RECOMMENDED: ['SUBMITTED', 'APPROVED', 'NOT_SELECTED', 'REJECTED', 'EXPIRED'],
  // The vendor declined the work order that came from it.
  APPROVED: ['WITHDRAWN'],
  // Reopened after the chosen vendor declined.
  NOT_SELECTED: ['SUBMITTED'],
  REJECTED: [],
  WITHDRAWN: [],
  EXPIRED: [],
  SUPERSEDED: [],
};

export const WORK_ORDER_TRANSITIONS: Record<WorkOrderStatus, WorkOrderStatus[]> = {
  ISSUED: ['ACCEPTED', 'DECLINED', 'CANCELLED'],
  // Work may start straight after acceptance, without a scheduled visit.
  ACCEPTED: ['SCHEDULED', 'IN_PROGRESS', 'CANCELLED'],
  SCHEDULED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['ON_HOLD', 'COMPLETED'],
  // CANCELLED from ON_HOLD is not in the specification's work-order table. The request table allows
  // ON_HOLD to CANCELLED, and the two always move together, so a held job can be abandoned.
  ON_HOLD: ['IN_PROGRESS', 'CANCELLED'],
  COMPLETED: ['VERIFIED', 'REWORK'],
  REWORK: ['IN_PROGRESS'],
  VERIFIED: ['CLOSED'],
  DECLINED: [],
  CLOSED: [],
  CANCELLED: [],
};

/** Quotations that are still in the running for a request. */
export const LIVE_QUOTATIONS = ['SUBMITTED', 'RECOMMENDED'] as const;
/** Quotations shown in the comparison: submitted ones and those already decided. */
export const COMPARED_QUOTATIONS = ['SUBMITTED', 'RECOMMENDED', 'APPROVED', 'NOT_SELECTED', 'REJECTED'] as const;
/** A work order that has not been declined or cancelled. */
export const DEAD_WORK_ORDERS = ['DECLINED', 'CANCELLED'] as const;
/** From these on, the vendor has taken the job and may see the address and the tenant's contact. */
export const ENGAGED_WORK_ORDERS = ['ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'REWORK', 'VERIFIED', 'CLOSED'] as const;
/** While the request is in one of these, vendors may still submit quotations. */
export const QUOTING_OPEN = ['QUOTATION_REQUIRED', 'QUOTATION_RECEIVED', 'OWNER_APPROVAL'] as const;

export function includes<T extends string>(list: readonly T[], value: string | null | undefined): value is T {
  return value != null && (list as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// The caller, resolved once per request
// ---------------------------------------------------------------------------------------------

export interface Viewer {
  auth: AuthContext;
  staff: boolean;
  owner: boolean;
  /** Set for a TENANT caller. */
  tenantId: string | null;
  /** Set for a VENDOR caller. */
  vendorId: string | null;
}

export const actorUserId = (actor: Actor): string | null => ('userId' in actor ? actor.userId : null);

// ---------------------------------------------------------------------------------------------
// Rows as they are locked for a state change
// ---------------------------------------------------------------------------------------------

export interface RequestRow {
  id: string;
  reference_no: string;
  property_id: string;
  unit_id: string | null;
  lease_id: string | null;
  tenant_id: string | null;
  raised_by_user_id: string;
  source: string;
  category: string;
  priority: 'P1' | 'P2' | 'P3' | 'P4' | null;
  status: MaintenanceStatus;
  title: string;
  description: string;
  location_note: string | null;
  assigned_manager_user_id: string | null;
  assigned_vendor_id: string | null;
  requires_quotation: boolean | null;
  is_emergency: boolean;
  estimated_cost_amount: number | null;
  approved_cost_amount: number | null;
  actual_cost_amount: number | null;
  currency: string;
  approved_quotation_id: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  sla_resolve_due_at: Date | null;
  sla_breached: boolean;
  rejection_count: number;
  completed_at: Date | null;
  verified_at: Date | null;
  closed_at: Date | null;
  tenant_rating: number | null;
  cancel_reason: string | null;
  version: number;
}

export interface WorkOrderRow {
  id: string;
  work_order_no: string;
  maintenance_request_id: string;
  quotation_id: string | null;
  vendor_id: string;
  status: WorkOrderStatus;
  scope: string;
  approved_amount: number;
  variation_amount: number;
  actual_amount: number | null;
  respond_by: Date | null;
  scheduled_start_at: Date | null;
  started_at: Date | null;
  completed_at: Date | null;
  paid_amount: number;
  payment_status: string;
  version: number;
}

export interface QuotationRow {
  id: string;
  quotation_no: string;
  quotation_request_id: string;
  maintenance_request_id: string;
  vendor_id: string;
  revision: number;
  status: QuotationStatus;
  discount_amount: number;
  total_amount: number;
  estimated_days: number;
  warranty_days: number | null;
  valid_until: string;
  notes: string | null;
  version: number;
}

// ---------------------------------------------------------------------------------------------
// Shared request bodies
// ---------------------------------------------------------------------------------------------

export const ReasonBody = z.object({ reason: zText(500, 3) });

/** An ISO 8601 timestamp with a zone, returned as a Date. */
export const zDateTime = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** Hours a vendor has to answer: 2 for the most urgent priority, otherwise 24. */
export function respondBy(priority: string | null, from = new Date()): Date {
  return new Date(from.getTime() + (priority === 'P1' ? 2 : 24) * 3_600_000);
}

// ---------------------------------------------------------------------------------------------
// Names shown to people outside the organization's staff
// ---------------------------------------------------------------------------------------------

export interface Person {
  user_id: string | null;
  role: Role | null;
  name: string | null;
  /** The business the person signs in for, when they are a vendor. */
  vendor_name: string | null;
  /** For a vendor: is theirs the business the request is assigned to? */
  assigned?: boolean | null;
}

const STAFF_ROLES: (Role | null)[] = ['OWNER', 'ADMIN', 'PROPERTY_MANAGER'];

/**
 * Staff see real names. A tenant sees the assigned vendor only as the business, never the contact
 * person, and a vendor who is merely quoting not at all.
 * A vendor sees the tenant's name only once they have accepted the work (`engaged`).
 */
export function shownName(viewer: Viewer, person: Person, engaged: boolean): string | null {
  if (person.user_id === null) return null;
  if (viewer.staff || person.user_id === viewer.auth.userId || STAFF_ROLES.includes(person.role)) return person.name;
  if (person.role === 'VENDOR') return viewer.vendorId || person.assigned === false ? 'Vendor' : (person.vendor_name ?? 'Vendor');
  if (person.role === 'TENANT') return viewer.vendorId && !engaged ? 'Tenant' : person.name;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Quotation arithmetic, in whole paise
// ---------------------------------------------------------------------------------------------

export interface ItemInput {
  item_type: 'MATERIAL' | 'LABOUR' | 'OTHER';
  description: string;
  quantity: number;
  unit?: string | null;
  unit_price_amount: number;
  tax_rate_bp?: number;
}

export interface ComputedQuotation {
  lines: { line_no: number; item_type: string; description: string; quantity: number; unit: string | null; unit_price_amount: number; tax_rate_bp: number; line_total_amount: number }[];
  material_amount: number;
  labour_amount: number;
  other_amount: number;
  discount_amount: number;
  tax_amount: number;
  total_amount: number;
}

const MAX_MONEY = 10_000_000_000_00n;

/**
 * Every amount of a quotation comes from its lines; the vendor never sends a total.
 *   line total = round(quantity x unit price)          tax per line = round(line total x rate / 10000)
 *   total      = material + labour + other - discount + tax
 * BigInt keeps the products exact; halves round up.
 */
export function computeQuotation(items: ItemInput[], discount: number): ComputedQuotation {
  const sums = { MATERIAL: 0n, LABOUR: 0n, OTHER: 0n };
  let tax = 0n;
  const lines = items.map((item, index) => {
    const hundredths = BigInt(Math.round(item.quantity * 100));
    const lineTotal = (hundredths * BigInt(item.unit_price_amount) + 50n) / 100n;
    const rate = BigInt(item.tax_rate_bp ?? 0);
    if (lineTotal > MAX_MONEY) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [
        { field: `items.${index}.unit_price_amount`, code: 'TOO_BIG', message: 'This line is too large.' },
      ]);
    }
    sums[item.item_type] += lineTotal;
    tax += (lineTotal * rate + 5000n) / 10000n;
    return {
      line_no: index + 1,
      item_type: item.item_type,
      description: item.description,
      quantity: Number(hundredths) / 100,
      unit: item.unit ?? null,
      unit_price_amount: item.unit_price_amount,
      tax_rate_bp: Number(rate),
      line_total_amount: Number(lineTotal),
    };
  });
  const subtotal = sums.MATERIAL + sums.LABOUR + sums.OTHER;
  if (BigInt(discount) > subtotal) {
    throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [
      { field: 'discount_amount', code: 'DISCOUNT_EXCEEDS_SUBTOTAL', message: 'The discount cannot be more than the amount before tax.' },
    ]);
  }
  const total = subtotal - BigInt(discount) + tax;
  if (total > MAX_MONEY) {
    throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [{ field: 'items', code: 'TOO_BIG', message: 'The total is too large.' }]);
  }
  return {
    lines,
    material_amount: Number(sums.MATERIAL),
    labour_amount: Number(sums.LABOUR),
    other_amount: Number(sums.OTHER),
    discount_amount: discount,
    tax_amount: Number(tax),
    total_amount: Number(total),
  };
}
