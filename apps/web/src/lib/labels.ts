import type {
  AttachmentStage,
  CommentVisibility,
  ExpenseCategory,
  Expense,
  Furnishing,
  IdType,
  InvoiceLine,
  InvoiceStatus,
  LateFeeType,
  LeaseStatus,
  MaintenanceCategory,
  MaintenanceStatus,
  ManagerTask,
  Member,
  OccupancyStatus,
  OrganizationType,
  PaymentMode,
  PaymentStatus,
  Priority,
  PropertyStatus,
  PropertyType,
  QuotationRequestStatus,
  QuotationStatus,
  RentScheduleItem,
  Role,
  Settlement,
  Tenant,
  TenantStatus,
  UnitType,
  Vendor,
  WorkOrder,
  WorkOrderStatus,
  WorkOrderVariation,
} from '@pm/types';

/**
 * Plain words for every code the API sends. Screens never show a raw enum value:
 * "Waiting for owner approval", not OWNER_APPROVAL.
 */

export type Tone = 'neutral' | 'info' | 'ok' | 'warn' | 'danger';

export interface StatusInfo {
  label: string;
  tone: Tone;
}

type StatusMap<K extends string> = Record<K, StatusInfo>;

/** Reads a map defensively: an unknown code (a newer API) still renders as readable words. */
export function lookup<K extends string>(map: Record<K, StatusInfo>, value: string | null | undefined): StatusInfo {
  if (!value) return { label: 'Not set', tone: 'neutral' };
  return (map as Record<string, StatusInfo>)[value] ?? { label: humanize(value), tone: 'neutral' };
}

/** Reads a label map defensively, as `lookup` does for statuses. */
export function label<K extends string>(map: Record<K, string>, value: string | null | undefined): string {
  if (!value) return '–';
  return (map as Record<string, string>)[value] ?? humanize(value);
}

/** OWNER_APPROVAL -> "Owner approval". Used for codes this build does not know. */
export function humanize(code: string): string {
  const words = code.replace(/[_.]+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

/** Turns a label map into `{ value, label }` options for a select. */
export function optionsOf<K extends string>(map: Record<K, string | StatusInfo>): { value: K; label: string }[] {
  return (Object.keys(map) as K[]).map((value) => {
    const entry = map[value];
    return { value, label: typeof entry === 'string' ? entry : entry.label };
  });
}

// -------------------------------------------------------------------------------------------------
// People and organizations
// -------------------------------------------------------------------------------------------------

export const ROLE_LABEL: Record<Role, string> = {
  OWNER: 'Owner',
  ADMIN: 'Administrator',
  PROPERTY_MANAGER: 'Property manager',
  TENANT: 'Tenant',
  VENDOR: 'Vendor',
};

export const ORGANIZATION_TYPE_LABEL: Record<OrganizationType, string> = {
  INDIVIDUAL_OWNER: 'Individual owner',
  MANAGEMENT_FIRM: 'Property management firm',
};

export const MEMBER_STATUS: StatusMap<Member['status']> = {
  INVITED: { label: 'Invited', tone: 'info' },
  ACTIVE: { label: 'Active', tone: 'ok' },
  SUSPENDED: { label: 'Suspended', tone: 'warn' },
  REMOVED: { label: 'Removed', tone: 'neutral' },
};

// -------------------------------------------------------------------------------------------------
// Properties and units
// -------------------------------------------------------------------------------------------------

export const PROPERTY_TYPE_LABEL: Record<PropertyType, string> = {
  APARTMENT: 'Apartment',
  INDEPENDENT_HOUSE: 'Independent house',
  VILLA: 'Villa',
  BUILDING: 'Building',
  COMMERCIAL: 'Commercial',
};

export const PROPERTY_STATUS: StatusMap<PropertyStatus> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  ACTIVE: { label: 'Active', tone: 'ok' },
  INACTIVE: { label: 'Inactive', tone: 'warn' },
  ARCHIVED: { label: 'Archived', tone: 'neutral' },
};

export const UNIT_TYPE_LABEL: Record<UnitType, string> = {
  STUDIO: 'Studio',
  '1BHK': '1 BHK',
  '2BHK': '2 BHK',
  '3BHK': '3 BHK',
  '4BHK_PLUS': '4 BHK or larger',
  ROOM: 'Room',
  SHOP: 'Shop',
  OFFICE: 'Office',
};

export const OCCUPANCY_STATUS: StatusMap<OccupancyStatus> = {
  VACANT: { label: 'Vacant', tone: 'info' },
  RESERVED: { label: 'Reserved', tone: 'info' },
  OCCUPIED: { label: 'Occupied', tone: 'ok' },
  NOTICE: { label: 'On notice', tone: 'warn' },
  UNDER_MAINTENANCE: { label: 'Under maintenance', tone: 'warn' },
  INACTIVE: { label: 'Inactive', tone: 'neutral' },
};

export const FURNISHING_LABEL: Record<Furnishing, string> = {
  UNFURNISHED: 'Unfurnished',
  SEMI_FURNISHED: 'Semi-furnished',
  FURNISHED: 'Furnished',
};

// -------------------------------------------------------------------------------------------------
// Tenants and leases
// -------------------------------------------------------------------------------------------------

export const TENANT_STATUS: StatusMap<TenantStatus> = {
  INVITED: { label: 'Invited', tone: 'info' },
  APPLICATION: { label: 'Filling in application', tone: 'info' },
  VERIFICATION: { label: 'Waiting for verification', tone: 'warn' },
  APPROVED: { label: 'Approved', tone: 'ok' },
  ACTIVE: { label: 'Active', tone: 'ok' },
  NOTICE_PERIOD: { label: 'On notice', tone: 'warn' },
  VACATED: { label: 'Vacated', tone: 'neutral' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'neutral' },
};

export const KYC_STATUS: StatusMap<Tenant['kyc_status']> = {
  NOT_STARTED: { label: 'Not started', tone: 'neutral' },
  PENDING: { label: 'Pending', tone: 'warn' },
  VERIFIED: { label: 'Verified', tone: 'ok' },
  FAILED: { label: 'Failed', tone: 'danger' },
};

export const ID_TYPE_LABEL: Record<IdType, string> = {
  AADHAAR: 'Aadhaar',
  PAN: 'PAN card',
  PASSPORT: 'Passport',
  DRIVING_LICENCE: 'Driving licence',
  VOTER_ID: 'Voter ID',
};

export const LEASE_STATUS: StatusMap<LeaseStatus> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  PENDING_SIGNATURE: { label: 'Waiting for signature', tone: 'warn' },
  SIGNED: { label: 'Signed, not yet active', tone: 'info' },
  ACTIVE: { label: 'Active', tone: 'ok' },
  NOTICE_PERIOD: { label: 'Notice period', tone: 'warn' },
  ENDED: { label: 'Ended', tone: 'neutral' },
  TERMINATED: { label: 'Terminated', tone: 'danger' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export const LATE_FEE_TYPE_LABEL: Record<LateFeeType, string> = {
  NONE: 'No late fee',
  FLAT: 'Flat amount',
  PER_DAY: 'Amount per day',
  PERCENT: 'Percentage of the unpaid amount',
};

export const SCHEDULE_STATUS: StatusMap<RentScheduleItem['status']> = {
  SCHEDULED: { label: 'Scheduled', tone: 'neutral' },
  INVOICED: { label: 'Invoiced', tone: 'ok' },
  SKIPPED: { label: 'Skipped', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

// -------------------------------------------------------------------------------------------------
// Rent and payments
// -------------------------------------------------------------------------------------------------

export const INVOICE_STATUS: StatusMap<InvoiceStatus> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  ISSUED: { label: 'Due', tone: 'info' },
  PARTIALLY_PAID: { label: 'Partly paid', tone: 'warn' },
  PAID: { label: 'Paid', tone: 'ok' },
  OVERDUE: { label: 'Overdue', tone: 'danger' },
  VOID: { label: 'Void', tone: 'neutral' },
  WRITTEN_OFF: { label: 'Written off', tone: 'neutral' },
};

export const INVOICE_TYPE_LABEL: Record<'RENT' | 'DEPOSIT' | 'ADJUSTMENT' | 'OTHER', string> = {
  RENT: 'Rent',
  DEPOSIT: 'Security deposit',
  ADJUSTMENT: 'Adjustment',
  OTHER: 'Other',
};

export const INVOICE_LINE_LABEL: Record<InvoiceLine['line_type'], string> = {
  RENT: 'Rent',
  MAINTENANCE_CHARGE: 'Maintenance charge',
  LATE_FEE: 'Late fee',
  ADJUSTMENT: 'Adjustment',
  WAIVER: 'Waiver',
  CREDIT_APPLIED: 'Credit applied',
};

export const PAYMENT_STATUS: StatusMap<PaymentStatus> = {
  CREATED: { label: 'Started', tone: 'neutral' },
  PENDING: { label: 'Processing', tone: 'warn' },
  AUTHORIZED: { label: 'Authorized, not yet captured', tone: 'warn' },
  CAPTURED: { label: 'Received', tone: 'ok' },
  FAILED: { label: 'Failed', tone: 'danger' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  PARTIALLY_REFUNDED: { label: 'Partly refunded', tone: 'warn' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
};

export const PAYMENT_MODE_LABEL: Record<PaymentMode | 'UPI', string> = {
  ONLINE: 'Online',
  CASH: 'Cash',
  BANK_TRANSFER: 'Bank transfer',
  CHEQUE: 'Cheque',
  UPI: 'UPI',
};

export const PAYMENT_METHOD_LABEL: Record<'UPI' | 'CARD' | 'NETBANKING' | 'WALLET', string> = {
  UPI: 'UPI',
  CARD: 'Card',
  NETBANKING: 'Net banking',
  WALLET: 'Wallet',
};

export const SETTLEMENT_STATUS: StatusMap<Settlement['status']> = {
  PENDING: { label: 'Pending', tone: 'neutral' },
  PROCESSING: { label: 'Processing', tone: 'warn' },
  SETTLED: { label: 'Settled', tone: 'ok' },
  FAILED: { label: 'Failed', tone: 'danger' },
  REVERSED: { label: 'Reversed', tone: 'danger' },
};

// -------------------------------------------------------------------------------------------------
// Maintenance, quotations and work orders
// -------------------------------------------------------------------------------------------------

export const MAINTENANCE_CATEGORY_LABEL: Record<MaintenanceCategory, string> = {
  PLUMBING: 'Plumbing',
  ELECTRICAL: 'Electrical',
  AC: 'Air conditioning',
  APPLIANCE: 'Appliance',
  WATER_LEAKAGE: 'Water leakage',
  CIVIL: 'Civil work',
  PAINTING: 'Painting',
  CLEANING: 'Cleaning',
  OTHER: 'Other',
};

export const MAINTENANCE_STATUS: StatusMap<MaintenanceStatus> = {
  CREATED: { label: 'Reported', tone: 'info' },
  TRIAGED: { label: 'Reviewed, waiting to be assigned', tone: 'info' },
  ASSIGNED: { label: 'Assigned', tone: 'info' },
  QUOTATION_REQUIRED: { label: 'Waiting for quotations', tone: 'warn' },
  QUOTATION_RECEIVED: { label: 'Quotations received', tone: 'info' },
  OWNER_APPROVAL: { label: 'Waiting for owner approval', tone: 'warn' },
  APPROVED: { label: 'Approved, work order issued', tone: 'ok' },
  WORK_IN_PROGRESS: { label: 'Work in progress', tone: 'info' },
  COMPLETED: { label: 'Work completed, waiting for confirmation', tone: 'warn' },
  VERIFIED: { label: 'Confirmed, waiting to be closed', tone: 'ok' },
  CLOSED: { label: 'Closed', tone: 'neutral' },
  ON_HOLD: { label: 'On hold', tone: 'warn' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

/** Shorter wording for a tenant, who does not see quotations or approvals. */
export const MAINTENANCE_STATUS_FOR_TENANT: StatusMap<MaintenanceStatus> = {
  CREATED: { label: 'Reported', tone: 'info' },
  TRIAGED: { label: 'Being reviewed', tone: 'info' },
  ASSIGNED: { label: 'Being arranged', tone: 'info' },
  QUOTATION_REQUIRED: { label: 'Being arranged', tone: 'info' },
  QUOTATION_RECEIVED: { label: 'Being arranged', tone: 'info' },
  OWNER_APPROVAL: { label: 'Being arranged', tone: 'info' },
  APPROVED: { label: 'Work scheduled', tone: 'info' },
  WORK_IN_PROGRESS: { label: 'Work in progress', tone: 'info' },
  COMPLETED: { label: 'Work completed, please confirm', tone: 'warn' },
  VERIFIED: { label: 'Confirmed', tone: 'ok' },
  CLOSED: { label: 'Closed', tone: 'neutral' },
  ON_HOLD: { label: 'On hold', tone: 'warn' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export const PRIORITY: StatusMap<Priority> = {
  P1: { label: 'P1\u00a0–\u2060\u00a0emergency', tone: 'danger' },
  P2: { label: 'P2\u00a0–\u2060\u00a0urgent', tone: 'warn' },
  P3: { label: 'P3\u00a0–\u2060\u00a0normal', tone: 'neutral' },
  P4: { label: 'P4\u00a0–\u2060\u00a0low', tone: 'neutral' },
};

export const MAINTENANCE_SOURCE_LABEL: Record<'TENANT' | 'MANAGER' | 'OWNER' | 'INSPECTION', string> = {
  TENANT: 'Tenant',
  MANAGER: 'Property manager',
  OWNER: 'Owner',
  INSPECTION: 'Inspection',
};

export const ATTACHMENT_STAGE_LABEL: Record<AttachmentStage, string> = {
  REPORTED: 'When reported',
  BEFORE: 'Before work',
  DURING: 'During work',
  AFTER: 'After work',
  INVOICE: 'Vendor invoice',
  OTHER: 'Other',
};

export const COMMENT_VISIBILITY_LABEL: Record<CommentVisibility, string> = {
  ALL: 'Everyone on this request',
  INTERNAL: 'Staff only',
  TENANT_THREAD: 'Tenant and staff',
  VENDOR_THREAD: 'Vendor and staff',
  OWNER_THREAD: 'Owner and manager',
};

export const QUOTATION_REQUEST_STATUS: StatusMap<QuotationRequestStatus> = {
  SENT: { label: 'Sent, not yet opened', tone: 'neutral' },
  VIEWED: { label: 'Opened, no quotation yet', tone: 'info' },
  DECLINED: { label: 'Declined', tone: 'neutral' },
  QUOTED: { label: 'Quotation received', tone: 'ok' },
  EXPIRED: { label: 'Expired without a reply', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

/** The same statuses in the vendor's own words. */
export const QUOTATION_REQUEST_STATUS_FOR_VENDOR: StatusMap<QuotationRequestStatus> = {
  SENT: { label: 'New request', tone: 'warn' },
  VIEWED: { label: 'Waiting for your quotation', tone: 'warn' },
  DECLINED: { label: 'You declined', tone: 'neutral' },
  QUOTED: { label: 'Quotation sent', tone: 'ok' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export const QUOTATION_STATUS: StatusMap<QuotationStatus> = {
  DRAFT: { label: 'Draft, not sent', tone: 'neutral' },
  SUBMITTED: { label: 'Submitted', tone: 'info' },
  RECOMMENDED: { label: 'Recommended by the manager', tone: 'info' },
  APPROVED: { label: 'Approved', tone: 'ok' },
  NOT_SELECTED: { label: 'Not selected', tone: 'neutral' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
  WITHDRAWN: { label: 'Withdrawn', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  SUPERSEDED: { label: 'Replaced by a newer revision', tone: 'neutral' },
};

/** The same statuses for the vendor who sent the quotation. How the client is deciding stays out of it. */
export const QUOTATION_STATUS_FOR_VENDOR: StatusMap<QuotationStatus> = {
  DRAFT: { label: 'Draft, not sent', tone: 'neutral' },
  SUBMITTED: { label: 'Sent, being considered', tone: 'info' },
  RECOMMENDED: { label: 'Sent, being considered', tone: 'info' },
  APPROVED: { label: 'Approved', tone: 'ok' },
  NOT_SELECTED: { label: 'Not selected', tone: 'neutral' },
  REJECTED: { label: 'Not accepted', tone: 'neutral' },
  WITHDRAWN: { label: 'Withdrawn by you', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  SUPERSEDED: { label: 'Replaced by a newer revision', tone: 'neutral' },
};

export const QUOTATION_ITEM_TYPE_LABEL: Record<'MATERIAL' | 'LABOUR' | 'OTHER', string> = {
  MATERIAL: 'Material',
  LABOUR: 'Labour',
  OTHER: 'Other',
};

export const WORK_ORDER_STATUS: StatusMap<WorkOrderStatus> = {
  ISSUED: { label: 'Issued, waiting for the vendor', tone: 'warn' },
  ACCEPTED: { label: 'Accepted, not yet scheduled', tone: 'info' },
  DECLINED: { label: 'Declined by the vendor', tone: 'danger' },
  SCHEDULED: { label: 'Scheduled', tone: 'info' },
  IN_PROGRESS: { label: 'Work in progress', tone: 'info' },
  ON_HOLD: { label: 'On hold', tone: 'warn' },
  COMPLETED: { label: 'Completed, waiting for confirmation', tone: 'warn' },
  REWORK: { label: 'Reopened for rework', tone: 'danger' },
  VERIFIED: { label: 'Work confirmed', tone: 'ok' },
  CLOSED: { label: 'Closed', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export const VARIATION_STATUS: StatusMap<WorkOrderVariation['status']> = {
  REQUESTED: { label: 'Waiting for a decision', tone: 'warn' },
  APPROVED: { label: 'Approved', tone: 'ok' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
};

export const VENDOR_PAYMENT_STATUS: StatusMap<WorkOrder['payment_status']> = {
  UNPAID: { label: 'Not paid yet', tone: 'neutral' },
  PARTIALLY_PAID: { label: 'Partly paid', tone: 'warn' },
  PAID: { label: 'Paid', tone: 'ok' },
};

export const VENDOR_STATUS: StatusMap<Vendor['status']> = {
  INVITED: { label: 'Invited', tone: 'info' },
  ACTIVE: { label: 'Active', tone: 'ok' },
  SUSPENDED: { label: 'Suspended', tone: 'warn' },
  BLOCKED: { label: 'Blocked', tone: 'danger' },
};

// -------------------------------------------------------------------------------------------------
// Expenses, tasks, notifications
// -------------------------------------------------------------------------------------------------

export const EXPENSE_CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  MAINTENANCE: 'Maintenance',
  REPAIR: 'Repair',
  PROPERTY_TAX: 'Property tax',
  UTILITY: 'Utility',
  VENDOR_PAYMENT: 'Vendor payment',
  MANAGEMENT_FEE: 'Management fee',
  INSURANCE: 'Insurance',
  OTHER: 'Other',
};

export const EXPENSE_STATUS: StatusMap<Expense['status']> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  PENDING_APPROVAL: { label: 'Waiting for approval', tone: 'warn' },
  APPROVED: { label: 'Approved', tone: 'ok' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
  PAID: { label: 'Paid', tone: 'ok' },
  VOID: { label: 'Void', tone: 'neutral' },
};

export const PAID_BY_LABEL: Record<'OWNER' | 'MANAGER' | 'ORGANIZATION', string> = {
  OWNER: 'Owner',
  MANAGER: 'Property manager',
  ORGANIZATION: 'Organization account',
};

export const MANAGER_TASK_LABEL: Record<ManagerTask['kind'], string> = {
  TRIAGE: 'Review new request',
  ASSIGN: 'Assign',
  CHASE_QUOTATIONS: 'Chase quotations',
  REVIEW_QUOTATIONS: 'Review quotations',
  VERIFY_WORK: 'Check completed work',
  CLOSE_REQUEST: 'Close request',
  OVERDUE_RENT: 'Overdue rent',
  TENANT_VERIFICATION: 'Verify tenant',
};

export const NOTIFICATION_CATEGORY_LABEL: Record<'RENT' | 'MAINTENANCE' | 'QUOTATION' | 'INSPECTION' | 'DOCUMENT' | 'ACCOUNT', string> = {
  RENT: 'Rent',
  MAINTENANCE: 'Maintenance',
  QUOTATION: 'Quotation',
  INSPECTION: 'Inspection',
  DOCUMENT: 'Document',
  ACCOUNT: 'Account',
};
