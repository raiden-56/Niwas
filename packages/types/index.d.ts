/**
 * API contract for /api/v1. This file is the single source of truth for request and response
 * shapes; docs/api/contract.md lists which endpoint uses which type.
 *
 * Conventions
 *  - JSON is snake_case.
 *  - Every success body is `{ data: T }`; lists are `{ data: T[], next_cursor: string | null }`.
 *  - Errors are RFC 9457 problem documents (`Problem`) with a stable `code`.
 *  - Money is an integer number of minor units (paise) in fields ending `_amount`.
 *  - Dates are `YYYY-MM-DD`; timestamps are ISO 8601 UTC.
 *  - Records with a `version` accept an optional `If-Match: "<version>"` header on writes (412 on mismatch).
 */

export type Uuid = string;
export type IsoDate = string;
export type IsoDateTime = string;
/** Integer minor units (paise). 2600000 = Rs 26,000.00 */
export type Money = number;

export interface One<T> {
  data: T;
}
export interface Paged<T> {
  data: T[];
  next_cursor: string | null;
}
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: { field: string; code: string; message: string }[];
  request_id?: string;
}

// ------------------------------------------------------------------------------------------------
// Identity
// ------------------------------------------------------------------------------------------------
export type Role = 'OWNER' | 'PROPERTY_MANAGER' | 'TENANT' | 'VENDOR' | 'ADMIN';
export type StaffRole = 'OWNER' | 'PROPERTY_MANAGER' | 'ADMIN';
export type OrganizationType = 'INDIVIDUAL_OWNER' | 'MANAGEMENT_FIRM';

export interface OtpRequest {
  /** Ten-digit Indian mobile number or E.164. */
  phone: string;
}
export interface OtpChallenge {
  challenge_id: Uuid;
  expires_in: number;
  /** Present only in development builds with DEV_EXPOSE_OTP=true. Never in production. */
  dev_otp?: string;
}
export interface RegisterRequest {
  challenge_id: Uuid;
  otp: string;
  full_name: string;
  organization_name: string;
  organization_type: OrganizationType;
}
export interface LoginRequest {
  challenge_id: Uuid;
  otp: string;
  /** Needed only when the user belongs to more than one organization. */
  organization_id?: Uuid;
}
export interface SwitchOrganizationRequest {
  organization_id: Uuid;
}
export interface Membership {
  organization_id: Uuid;
  organization_name: string;
  role: Role;
}
export interface Me {
  id: Uuid;
  full_name: string;
  phone: string | null;
  role: Role;
  organization: { id: Uuid; name: string; type: OrganizationType; currency: string; timezone: string };
  memberships: Membership[];
  /** Set when role is TENANT. */
  tenant_id: Uuid | null;
  /** Set when role is VENDOR. */
  vendor_id: Uuid | null;
}
/**
 * GET /dev/demo-accounts. Exists only in development builds with DEV_EXPOSE_OTP=true (404 otherwise).
 * Lets the sign-in page offer the seeded demo users.
 */
export interface DemoAccount {
  label: string;
  role: Role;
  phone: string;
}
/** The refresh token travels only in an httpOnly cookie; it is never in a response body. */
export interface Session {
  access_token: string;
  /** Seconds until the access token expires. */
  expires_in: number;
  user: Me;
}

// ------------------------------------------------------------------------------------------------
// Organization
// ------------------------------------------------------------------------------------------------
export type Priority = 'P1' | 'P2' | 'P3' | 'P4';

export interface OrgSettings {
  /** A property manager may approve a quotation up to this total without the owner. */
  manager_approval_limit_amount: Money;
  /** A vendor may be assigned without quotations when the estimate is at or below this. */
  direct_assign_limit_amount: Money;
  /** Limit for direct assignment when the request is marked as an emergency. */
  emergency_spend_limit_amount: Money;
  /** Quotations needed before one can be sent for approval. */
  quotation_min_count: number;
  /** Hours a tenant has to confirm completed work before it is confirmed automatically. */
  tenant_verification_hours: number;
  /** Days before the due date on which a rent invoice is issued. */
  invoice_lead_days: number;
  default_grace_days: number;
  sla_resolve_hours: Record<Priority, number>;
}
export interface Organization {
  id: Uuid;
  name: string;
  type: OrganizationType;
  status: 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  currency: string;
  timezone: string;
  gstin: string | null;
  settings: OrgSettings;
  version: number;
}
export interface UpdateOrganizationRequest {
  name?: string;
  gstin?: string | null;
  settings?: Partial<OrgSettings>;
}
export interface Member {
  user_id: Uuid;
  full_name: string;
  phone: string | null;
  role: Role;
  status: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REMOVED';
  joined_at: IsoDateTime | null;
}
export interface InviteMemberRequest {
  full_name: string;
  phone: string;
  role: StaffRole;
}

// ------------------------------------------------------------------------------------------------
// Properties and units
// ------------------------------------------------------------------------------------------------
export type PropertyType = 'APARTMENT' | 'INDEPENDENT_HOUSE' | 'VILLA' | 'BUILDING' | 'COMMERCIAL';
export type PropertyStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
export type UnitType = 'STUDIO' | '1BHK' | '2BHK' | '3BHK' | '4BHK_PLUS' | 'ROOM' | 'SHOP' | 'OFFICE';
export type OccupancyStatus = 'VACANT' | 'RESERVED' | 'OCCUPIED' | 'NOTICE' | 'UNDER_MAINTENANCE' | 'INACTIVE';
export type Furnishing = 'UNFURNISHED' | 'SEMI_FURNISHED' | 'FURNISHED';

export interface PropertyManagerRef {
  user_id: Uuid;
  full_name: string;
  role: 'PRIMARY' | 'SECONDARY';
}
export interface Property {
  id: Uuid;
  reference_no: string;
  name: string;
  type: PropertyType;
  status: PropertyStatus;
  address_line1: string;
  address_line2: string | null;
  locality: string | null;
  city: string;
  state_code: string;
  postal_code: string;
  units_count: number;
  occupied_units_count: number;
  managers: PropertyManagerRef[];
  version: number;
  created_at: IsoDateTime;
}
export interface CreatePropertyRequest {
  name: string;
  type: PropertyType;
  address_line1: string;
  address_line2?: string | null;
  locality?: string | null;
  city: string;
  /** Two-letter state code, for example KA. */
  state_code: string;
  /** Six digits. */
  postal_code: string;
}
export interface UpdatePropertyRequest extends Partial<CreatePropertyRequest> {
  /** DRAFT to ACTIVE, ACTIVE to INACTIVE and back, INACTIVE to ARCHIVED. */
  status?: PropertyStatus;
}
export interface AssignManagerRequest {
  manager_user_id: Uuid;
  role: 'PRIMARY' | 'SECONDARY';
}
export interface Unit {
  id: Uuid;
  property_id: Uuid;
  property_name: string;
  unit_number: string;
  type: UnitType;
  floor_level: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  carpet_area_sqft: number | null;
  furnishing: Furnishing | null;
  expected_rent_amount: Money | null;
  currency: string;
  occupancy_status: OccupancyStatus;
  current_lease: { id: Uuid; reference_no: string; tenant_name: string } | null;
  version: number;
}
export interface CreateUnitRequest {
  unit_number: string;
  type: UnitType;
  floor_level?: number | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  carpet_area_sqft?: number | null;
  furnishing?: Furnishing | null;
  expected_rent_amount?: Money | null;
}
export interface UpdateUnitRequest extends Partial<CreateUnitRequest> {
  /** Only VACANT, UNDER_MAINTENANCE and INACTIVE can be set by hand; leases drive the rest. */
  occupancy_status?: 'VACANT' | 'UNDER_MAINTENANCE' | 'INACTIVE';
}

// ------------------------------------------------------------------------------------------------
// Tenants and leases
// ------------------------------------------------------------------------------------------------
export type TenantStatus =
  | 'INVITED' | 'APPLICATION' | 'VERIFICATION' | 'APPROVED' | 'ACTIVE'
  | 'NOTICE_PERIOD' | 'VACATED' | 'REJECTED' | 'WITHDRAWN';
export type IdType = 'AADHAAR' | 'PAN' | 'PASSPORT' | 'DRIVING_LICENCE' | 'VOTER_ID';

export interface Tenant {
  id: Uuid;
  reference_no: string;
  full_name: string;
  phone: string;
  email: string | null;
  status: TenantStatus;
  kyc_status: 'NOT_STARTED' | 'PENDING' | 'VERIFIED' | 'FAILED';
  id_type: IdType | null;
  /** Only the last four characters of the identity document are ever stored. */
  id_last4: string | null;
  employer_name: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  permanent_address: string | null;
  verification_note: string | null;
  current_lease: { id: Uuid; reference_no: string; unit_label: string } | null;
  version: number;
  created_at: IsoDateTime;
}
export interface CreateTenantRequest {
  full_name: string;
  phone: string;
  email?: string | null;
}
export interface UpdateTenantRequest {
  full_name?: string;
  email?: string | null;
  employer_name?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  permanent_address?: string | null;
}
/** Moves the tenant to VERIFICATION. */
export interface SubmitApplicationRequest {
  id_type: IdType;
  id_last4: string;
  employer_name?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  permanent_address?: string | null;
}
export interface TenantDecisionRequest {
  /** Required when rejecting. */
  note?: string | null;
}

export type LeaseStatus =
  | 'DRAFT' | 'PENDING_SIGNATURE' | 'SIGNED' | 'ACTIVE' | 'NOTICE_PERIOD'
  | 'ENDED' | 'TERMINATED' | 'EXPIRED' | 'CANCELLED';
export type LateFeeType = 'NONE' | 'FLAT' | 'PER_DAY' | 'PERCENT';

export interface RentScheduleItem {
  id: Uuid;
  period_start: IsoDate;
  period_end: IsoDate;
  due_date: IsoDate;
  rent_amount: Money;
  other_charges_amount: Money;
  status: 'SCHEDULED' | 'INVOICED' | 'SKIPPED' | 'CANCELLED';
  invoice_id: Uuid | null;
}
export interface Lease {
  id: Uuid;
  reference_no: string;
  status: LeaseStatus;
  unit_id: Uuid;
  unit_label: string;
  property_id: Uuid;
  property_name: string;
  tenant_id: Uuid;
  tenant_name: string;
  start_date: IsoDate;
  end_date: IsoDate;
  rent_amount: Money;
  maintenance_charge_amount: Money;
  security_deposit_amount: Money;
  deposit_received_amount: Money;
  currency: string;
  /** Day of the month, 1 to 28. */
  rent_due_day: number;
  grace_days: number;
  late_fee_type: LateFeeType;
  /** FLAT and PER_DAY: paise. PERCENT: basis points of the unpaid amount (200 = 2%). */
  late_fee_value: number;
  late_fee_cap_amount: Money | null;
  partial_payment_allowed: boolean;
  min_partial_amount: Money | null;
  notice_period_days: number;
  notice_given_on: IsoDate | null;
  move_out_date: IsoDate | null;
  /** Money held for the tenant from an overpayment; applied to the next invoice. */
  credit_balance_amount: Money;
  activated_at: IsoDateTime | null;
  ended_at: IsoDateTime | null;
  end_reason: string | null;
  /** Present on GET /leases/{id}. */
  schedule?: RentScheduleItem[];
  allowed_actions: LeaseAction[];
  version: number;
}
export type LeaseAction = 'edit' | 'send_for_signature' | 'sign' | 'activate' | 'notice' | 'end' | 'terminate' | 'cancel';
export interface CreateLeaseRequest {
  unit_id: Uuid;
  tenant_id: Uuid;
  start_date: IsoDate;
  end_date: IsoDate;
  rent_amount: Money;
  maintenance_charge_amount?: Money;
  security_deposit_amount?: Money;
  rent_due_day: number;
  grace_days?: number;
  late_fee_type?: LateFeeType;
  late_fee_value?: number;
  late_fee_cap_amount?: Money | null;
  partial_payment_allowed?: boolean;
  min_partial_amount?: Money | null;
  notice_period_days?: number;
}
export type UpdateLeaseRequest = Partial<Omit<CreateLeaseRequest, 'unit_id' | 'tenant_id'>>;
export interface LeaseNoticeRequest {
  notice_given_on: IsoDate;
  move_out_date: IsoDate;
}
export interface LeaseEndRequest {
  reason: string;
  /** Defaults to today. */
  end_date?: IsoDate;
}

// ------------------------------------------------------------------------------------------------
// Rent invoices and payments
// ------------------------------------------------------------------------------------------------
export type InvoiceStatus = 'DRAFT' | 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'VOID' | 'WRITTEN_OFF';
export interface InvoiceLine {
  line_no: number;
  line_type: 'RENT' | 'MAINTENANCE_CHARGE' | 'LATE_FEE' | 'ADJUSTMENT' | 'WAIVER' | 'CREDIT_APPLIED';
  description: string;
  /** Negative for waivers and applied credit. */
  amount: Money;
}
export interface Invoice {
  id: Uuid;
  invoice_no: string;
  type: 'RENT' | 'DEPOSIT' | 'ADJUSTMENT' | 'OTHER';
  status: InvoiceStatus;
  lease_id: Uuid;
  lease_reference_no: string;
  tenant_id: Uuid;
  tenant_name: string;
  unit_id: Uuid;
  unit_label: string;
  property_id: Uuid;
  property_name: string;
  issue_date: IsoDate;
  due_date: IsoDate;
  period_start: IsoDate | null;
  period_end: IsoDate | null;
  subtotal_amount: Money;
  late_fee_amount: Money;
  tax_amount: Money;
  total_amount: Money;
  amount_paid: Money;
  /** total_amount minus amount_paid. */
  balance_amount: Money;
  currency: string;
  paid_at: IsoDateTime | null;
  void_reason: string | null;
  /** Whether this lease accepts a payment below the full balance, and the minimum if so. */
  partial_payment_allowed: boolean;
  min_partial_amount: Money | null;
  /** Present on GET /invoices/{id}. */
  lines?: InvoiceLine[];
  /** Present on GET /invoices/{id}. */
  payments?: Payment[];
  version: number;
}
export interface ReasonRequest {
  reason: string;
}

export type PaymentMode = 'ONLINE' | 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';
export type PaymentStatus =
  | 'CREATED' | 'PENDING' | 'AUTHORIZED' | 'CAPTURED' | 'FAILED' | 'EXPIRED' | 'PARTIALLY_REFUNDED' | 'REFUNDED';
export interface Payment {
  id: Uuid;
  payment_no: string;
  invoice_id: Uuid;
  invoice_no: string;
  tenant_name: string;
  unit_label: string;
  amount: Money;
  currency: string;
  mode: PaymentMode;
  method: 'UPI' | 'CARD' | 'NETBANKING' | 'WALLET' | null;
  status: PaymentStatus;
  gateway: string | null;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  /** Bank reference, cheque number or cash receipt reference for offline payments. */
  reference: string | null;
  paid_on: IsoDate | null;
  failure_reason: string | null;
  captured_at: IsoDateTime | null;
  refunded_amount: Money;
  receipt_no: string | null;
  /** True when the gateway captured a second payment for an invoice that was already settled. */
  is_duplicate: boolean;
  created_at: IsoDateTime;
}
/** Requires an `Idempotency-Key` header. */
export interface CreatePaymentRequest {
  invoice_id: Uuid;
  /** Must equal the balance unless the lease allows partial payments. */
  amount: Money;
}
export interface Checkout {
  gateway: string;
  order_id: string;
  /** Where to send the browser to pay. */
  checkout_url: string;
  expires_at: IsoDateTime;
}
export interface CreatePaymentResponse {
  payment: Payment;
  checkout: Checkout;
}
export interface VerifyPaymentRequest {
  payment_id: Uuid;
}
export interface OfflinePaymentRequest {
  invoice_id: Uuid;
  amount: Money;
  mode: 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';
  reference?: string | null;
  paid_on: IsoDate;
  proof_file_id?: Uuid | null;
}
export interface RefundRequest {
  amount: Money;
  reason: string;
}
export interface Receipt {
  receipt_no: string;
  payment_no: string;
  invoice_no: string;
  organization_name: string;
  tenant_name: string;
  property_name: string;
  unit_label: string;
  period_start: IsoDate | null;
  period_end: IsoDate | null;
  amount: Money;
  currency: string;
  mode: PaymentMode;
  method: string | null;
  reference: string | null;
  captured_at: IsoDateTime;
  invoice_total_amount: Money;
  invoice_balance_amount: Money;
}
export interface Settlement {
  id: Uuid;
  payment_id: Uuid;
  payment_no: string;
  gross_amount: Money;
  platform_fee_amount: Money;
  gateway_fee_amount: Money;
  net_amount: Money;
  status: 'PENDING' | 'PROCESSING' | 'SETTLED' | 'FAILED' | 'REVERSED';
  bank_reference: string | null;
  settled_at: IsoDateTime | null;
  created_at: IsoDateTime;
}
export interface RentCycleRequest {
  /** Development only: run the daily rent job as if today were this date. */
  as_of?: IsoDate;
}
export interface RentCycleResult {
  as_of: IsoDate;
  invoices_issued: number;
  marked_overdue: number;
  late_fees_applied: number;
  reminders_sent: number;
  leases_expired: number;
}

// ------------------------------------------------------------------------------------------------
// Files
// ------------------------------------------------------------------------------------------------
export type FilePurpose = 'MAINTENANCE' | 'PAYMENT_PROOF' | 'VENDOR_INVOICE' | 'QUOTATION' | 'DOCUMENT' | 'OTHER';
export interface UploadUrlRequest {
  original_name: string;
  /** image/jpeg, image/png, image/webp or application/pdf. */
  mime_type: string;
  /** At most 10 MB. */
  size_bytes: number;
  purpose: FilePurpose;
}
export interface UploadTarget {
  file_id: Uuid;
  /** PUT the raw bytes here with the given headers, then call POST /files/{id}/complete. */
  upload_url: string;
  method: 'PUT';
  headers: Record<string, string>;
  expires_at: IsoDateTime;
}
export interface FileRef {
  id: Uuid;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'IMAGE' | 'VIDEO' | 'PDF' | 'OTHER';
  status: 'PENDING_UPLOAD' | 'CLEAN' | 'REJECTED';
}
export interface DownloadUrl {
  /** Short-lived signed URL. */
  url: string;
  expires_at: IsoDateTime;
}

// ------------------------------------------------------------------------------------------------
// Vendors
// ------------------------------------------------------------------------------------------------
export type MaintenanceCategory =
  | 'PLUMBING' | 'ELECTRICAL' | 'AC' | 'APPLIANCE' | 'WATER_LEAKAGE' | 'CIVIL' | 'PAINTING' | 'CLEANING' | 'OTHER';

export interface Vendor {
  id: Uuid;
  business_name: string;
  contact_name: string;
  phone: string;
  email: string | null;
  gstin: string | null;
  status: 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
  categories: MaintenanceCategory[];
  service_areas: string[];
  rating_avg: number | null;
  rating_count: number;
  jobs_completed: number;
  version: number;
}
export interface CreateVendorRequest {
  business_name: string;
  contact_name: string;
  phone: string;
  email?: string | null;
  gstin?: string | null;
  categories: MaintenanceCategory[];
  service_areas?: string[];
}
export interface UpdateVendorRequest extends Partial<Omit<CreateVendorRequest, 'phone'>> {
  status?: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
}
export interface RateVendorRequest {
  work_order_id: Uuid;
  rating: 1 | 2 | 3 | 4 | 5;
  comment?: string | null;
}

// ------------------------------------------------------------------------------------------------
// Maintenance
// ------------------------------------------------------------------------------------------------
export type MaintenanceStatus =
  | 'CREATED' | 'TRIAGED' | 'ASSIGNED' | 'QUOTATION_REQUIRED' | 'QUOTATION_RECEIVED' | 'OWNER_APPROVAL'
  | 'APPROVED' | 'WORK_IN_PROGRESS' | 'COMPLETED' | 'VERIFIED' | 'CLOSED' | 'ON_HOLD' | 'CANCELLED';
export type MaintenanceAction =
  | 'edit' | 'triage' | 'assign' | 'request_quotations' | 'submit_for_approval' | 'approve' | 'reject'
  | 'start' | 'complete' | 'hold' | 'resume' | 'verify' | 'reopen' | 'close' | 'cancel' | 'comment' | 'attach';
export type AttachmentStage = 'REPORTED' | 'BEFORE' | 'DURING' | 'AFTER' | 'INVOICE' | 'OTHER';
export type CommentVisibility = 'ALL' | 'INTERNAL' | 'TENANT_THREAD' | 'VENDOR_THREAD' | 'OWNER_THREAD';

export interface MaintenanceRequest {
  id: Uuid;
  reference_no: string;
  status: MaintenanceStatus;
  priority: Priority | null;
  category: MaintenanceCategory;
  title: string;
  description: string;
  location_note: string | null;
  source: 'TENANT' | 'MANAGER' | 'OWNER' | 'INSPECTION';
  property_id: Uuid;
  property_name: string;
  unit_id: Uuid | null;
  unit_label: string | null;
  tenant_id: Uuid | null;
  tenant_name: string | null;
  raised_by_name: string;
  assigned_manager_user_id: Uuid | null;
  assigned_manager_name: string | null;
  assigned_vendor_id: Uuid | null;
  assigned_vendor_name: string | null;
  requires_quotation: boolean | null;
  is_emergency: boolean;
  /** Cost fields are null for tenants. Vendors see only their own figures. */
  estimated_cost_amount: Money | null;
  approved_cost_amount: Money | null;
  actual_cost_amount: Money | null;
  currency: string;
  approved_quotation_id: Uuid | null;
  sla_resolve_due_at: IsoDateTime | null;
  sla_breached: boolean;
  completed_at: IsoDateTime | null;
  verified_at: IsoDateTime | null;
  closed_at: IsoDateTime | null;
  tenant_rating: number | null;
  cancel_reason: string | null;
  version: number;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}
export interface StatusHistoryItem {
  from_status: string | null;
  to_status: string;
  actor_name: string | null;
  reason: string | null;
  occurred_at: IsoDateTime;
}
export interface MaintenanceComment {
  id: Uuid;
  author_name: string;
  author_role: Role | null;
  visibility: CommentVisibility;
  body: string;
  created_at: IsoDateTime;
}
export interface MaintenanceAttachment {
  id: Uuid;
  file: FileRef;
  stage: AttachmentStage;
  caption: string | null;
  uploaded_by_name: string;
  created_at: IsoDateTime;
}
export interface QuotationRequestSummary {
  id: Uuid;
  vendor_id: Uuid;
  vendor_name: string;
  status: QuotationRequestStatus;
  respond_by: IsoDateTime;
  responded_at: IsoDateTime | null;
}
export interface MaintenanceDetail extends MaintenanceRequest {
  history: StatusHistoryItem[];
  comments: MaintenanceComment[];
  attachments: MaintenanceAttachment[];
  /** Empty for tenants and vendors. */
  quotation_requests: QuotationRequestSummary[];
  /** The live work order, if any. Null for tenants. */
  work_order: WorkOrder | null;
  /** What the caller may do now. The client renders actions from this list, not from the status. */
  allowed_actions: MaintenanceAction[];
}
export interface CreateMaintenanceRequest {
  /** Staff must give property_id; tenants may omit both and the unit comes from their lease. */
  property_id?: Uuid;
  unit_id?: Uuid | null;
  category: MaintenanceCategory;
  title: string;
  description: string;
  location_note?: string | null;
  /** Uploaded, CLEAN files to attach at stage REPORTED. */
  attachment_file_ids?: Uuid[];
}
export interface UpdateMaintenanceRequest {
  category?: MaintenanceCategory;
  title?: string;
  description?: string;
  location_note?: string | null;
}
export interface TriageRequest {
  priority: Priority;
  is_emergency?: boolean;
  estimated_cost_amount?: Money | null;
  requires_quotation?: boolean;
}
/**
 * With no vendor_id the request is assigned to the calling manager and waits for the next step.
 * With vendor_id a work order is issued directly, which is allowed only within the organization's
 * direct-assignment limit (or emergency limit when the request is an emergency).
 */
export interface AssignRequest {
  vendor_id?: Uuid;
  scope?: string;
  amount?: Money;
}
export interface QuotationRequestRequest {
  vendor_ids: Uuid[];
  scope_note?: string | null;
  /** Defaults to 24 hours from now, 2 hours for P1. */
  respond_by?: IsoDateTime;
}
export interface SubmitForApprovalRequest {
  recommended_quotation_id: Uuid;
  /** Why this quotation. Required when it is not the lowest total. */
  note?: string | null;
}
export interface ApproveRequest {
  quotation_id: Uuid;
  /** Required when the approved quotation is not the recommended one. */
  reason?: string | null;
}
export interface VerifyRequest {
  rating?: 1 | 2 | 3 | 4 | 5;
  note?: string | null;
}
export interface CloseRequest {
  actual_cost_amount: Money;
  vendor_invoice_no?: string | null;
  vendor_invoice_file_id?: Uuid | null;
}
export interface CreateCommentRequest {
  body: string;
  /** Defaults to ALL. Tenants and vendors can only post to their own thread or ALL. */
  visibility?: CommentVisibility;
}
export interface AddAttachmentRequest {
  file_id: Uuid;
  stage: AttachmentStage;
  caption?: string | null;
}

// ------------------------------------------------------------------------------------------------
// Quotations
// ------------------------------------------------------------------------------------------------
export type QuotationRequestStatus = 'SENT' | 'VIEWED' | 'DECLINED' | 'QUOTED' | 'EXPIRED' | 'CANCELLED';
export type QuotationStatus =
  | 'DRAFT' | 'SUBMITTED' | 'RECOMMENDED' | 'APPROVED' | 'NOT_SELECTED' | 'REJECTED' | 'WITHDRAWN' | 'EXPIRED' | 'SUPERSEDED';

export interface QuotationItem {
  line_no: number;
  item_type: 'MATERIAL' | 'LABOUR' | 'OTHER';
  description: string;
  quantity: number;
  unit: string | null;
  unit_price_amount: Money;
  /** Tax rate in basis points: 1800 = 18%. */
  tax_rate_bp: number;
  /** quantity x unit price, before tax. */
  line_total_amount: Money;
}
export interface Quotation {
  id: Uuid;
  quotation_no: string;
  quotation_request_id: Uuid;
  maintenance_request_id: Uuid;
  vendor_id: Uuid;
  vendor_name: string;
  vendor_rating_avg: number | null;
  vendor_jobs_completed: number;
  revision: number;
  status: QuotationStatus;
  material_amount: Money;
  labour_amount: Money;
  other_amount: Money;
  discount_amount: Money;
  tax_amount: Money;
  total_amount: Money;
  currency: string;
  estimated_days: number;
  warranty_days: number | null;
  valid_until: IsoDate;
  notes: string | null;
  submitted_at: IsoDateTime | null;
  recommendation_note: string | null;
  decision_reason: string | null;
  items: QuotationItem[];
  version: number;
}
/**
 * Side-by-side view for the manager and owner. The markers are facts for the reader;
 * nothing is selected automatically, and the lowest price is never chosen by the system.
 */
export interface QuotationComparison {
  quotations: Quotation[];
  lowest_total_id: Uuid | null;
  fastest_id: Uuid | null;
  longest_warranty_id: Uuid | null;
  recommended_id: Uuid | null;
  approved_id: Uuid | null;
  min_required: number;
  received: number;
  requested: number;
  /** The manager's approval limit, so the client can show who has to approve. */
  manager_approval_limit_amount: Money;
}
/** What a vendor sees: the job, never another vendor's quotation. */
export interface VendorQuotationRequest {
  id: Uuid;
  maintenance_request_id: Uuid;
  reference_no: string;
  title: string;
  description: string;
  category: MaintenanceCategory;
  priority: Priority | null;
  property_name: string;
  locality: string | null;
  city: string;
  unit_label: string | null;
  scope_note: string | null;
  respond_by: IsoDateTime;
  status: QuotationRequestStatus;
  /** The vendor's latest quotation for this request, if any. */
  quotation: Quotation | null;
  attachments: MaintenanceAttachment[];
}
export interface QuotationItemInput {
  item_type: 'MATERIAL' | 'LABOUR' | 'OTHER';
  description: string;
  quantity: number;
  unit?: string | null;
  unit_price_amount: Money;
  tax_rate_bp?: number;
}
export interface CreateQuotationRequest {
  quotation_request_id: Uuid;
  items: QuotationItemInput[];
  discount_amount?: Money;
  estimated_days: number;
  warranty_days?: number | null;
  valid_until: IsoDate;
  notes?: string | null;
}
export type UpdateQuotationRequest = Partial<Omit<CreateQuotationRequest, 'quotation_request_id'>>;

// ------------------------------------------------------------------------------------------------
// Work orders
// ------------------------------------------------------------------------------------------------
export type WorkOrderStatus =
  | 'ISSUED' | 'ACCEPTED' | 'DECLINED' | 'SCHEDULED' | 'IN_PROGRESS' | 'ON_HOLD'
  | 'COMPLETED' | 'REWORK' | 'VERIFIED' | 'CLOSED' | 'CANCELLED';
export type WorkOrderAction =
  | 'accept' | 'decline' | 'schedule' | 'start' | 'complete' | 'request_variation' | 'decide_variation' | 'record_payment';

export interface WorkOrderVariation {
  id: Uuid;
  amount: Money;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED';
  decision_note: string | null;
  created_at: IsoDateTime;
}
export interface WorkOrder {
  id: Uuid;
  work_order_no: string;
  maintenance_request_id: Uuid;
  reference_no: string;
  title: string;
  category: MaintenanceCategory;
  priority: Priority | null;
  property_name: string;
  unit_label: string | null;
  /** Full address. Vendors receive it only after accepting the work order. */
  address: string | null;
  /** Tenant contact for access. Vendors receive it only after accepting. */
  site_contact_name: string | null;
  site_contact_phone: string | null;
  quotation_id: Uuid | null;
  vendor_id: Uuid;
  vendor_name: string;
  status: WorkOrderStatus;
  scope: string;
  approved_amount: Money;
  variation_amount: Money;
  actual_amount: Money | null;
  currency: string;
  respond_by: IsoDateTime | null;
  scheduled_start_at: IsoDateTime | null;
  started_at: IsoDateTime | null;
  completed_at: IsoDateTime | null;
  completion_note: string | null;
  verified_at: IsoDateTime | null;
  closed_at: IsoDateTime | null;
  warranty_until: IsoDate | null;
  vendor_invoice_no: string | null;
  payment_status: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
  paid_amount: Money;
  variations: WorkOrderVariation[];
  attachments: MaintenanceAttachment[];
  allowed_actions: WorkOrderAction[];
  version: number;
  created_at: IsoDateTime;
}
export interface AcceptWorkOrderRequest {
  /** When given, the work order goes straight to SCHEDULED. */
  scheduled_start_at?: IsoDateTime;
}
export interface ScheduleWorkOrderRequest {
  scheduled_start_at: IsoDateTime;
}
export interface StartWorkRequest {
  /** At least one CLEAN image taken before work begins. */
  before_file_ids: Uuid[];
}
export interface CompleteWorkRequest {
  /** At least one CLEAN image of the finished work. */
  after_file_ids: Uuid[];
  completion_note: string;
}
export interface VariationRequest {
  amount: Money;
  reason: string;
}
export interface VariationDecisionRequest {
  note?: string | null;
}
export interface RecordVendorPaymentRequest {
  amount: Money;
  mode: 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'UPI';
  reference?: string | null;
}

// ------------------------------------------------------------------------------------------------
// Expenses
// ------------------------------------------------------------------------------------------------
export type ExpenseCategory =
  | 'MAINTENANCE' | 'REPAIR' | 'PROPERTY_TAX' | 'UTILITY' | 'VENDOR_PAYMENT' | 'MANAGEMENT_FEE' | 'INSURANCE' | 'OTHER';
export interface Expense {
  id: Uuid;
  expense_no: string;
  property_id: Uuid;
  property_name: string;
  unit_id: Uuid | null;
  unit_label: string | null;
  category: ExpenseCategory;
  vendor_id: Uuid | null;
  vendor_name: string | null;
  work_order_id: Uuid | null;
  description: string;
  expense_date: IsoDate;
  amount: Money;
  tax_amount: Money;
  total_amount: Money;
  currency: string;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'PAID' | 'VOID';
  paid_by: 'OWNER' | 'MANAGER' | 'ORGANIZATION' | null;
  payment_mode: string | null;
  payment_reference: string | null;
  receipt_file_id: Uuid | null;
  version: number;
  created_at: IsoDateTime;
}
export interface CreateExpenseRequest {
  property_id: Uuid;
  unit_id?: Uuid | null;
  category: ExpenseCategory;
  vendor_id?: Uuid | null;
  description: string;
  expense_date: IsoDate;
  amount: Money;
  tax_amount?: Money;
  paid_by?: 'OWNER' | 'MANAGER' | 'ORGANIZATION' | null;
  payment_mode?: string | null;
  payment_reference?: string | null;
  receipt_file_id?: Uuid | null;
}
export type UpdateExpenseRequest = Partial<Omit<CreateExpenseRequest, 'property_id'>>;

// ------------------------------------------------------------------------------------------------
// Notifications and audit
// ------------------------------------------------------------------------------------------------
export type NotificationCategory = 'RENT' | 'MAINTENANCE' | 'QUOTATION' | 'INSPECTION' | 'DOCUMENT' | 'ACCOUNT';
export interface Notification {
  id: Uuid;
  category: NotificationCategory;
  title: string;
  body: string;
  /** For deep links: INVOICE, PAYMENT, LEASE, MAINTENANCE_REQUEST, QUOTATION_REQUEST, WORK_ORDER, TENANT. */
  entity_type: string | null;
  entity_id: Uuid | null;
  priority: 'NORMAL' | 'HIGH';
  read_at: IsoDateTime | null;
  created_at: IsoDateTime;
}
export interface NotificationList extends Paged<Notification> {
  unread_count: number;
}
export interface AuditLog {
  id: Uuid;
  actor_type: 'USER' | 'SYSTEM' | 'WEBHOOK';
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  resource_type: string;
  resource_id: Uuid;
  resource_ref: string | null;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  reason: string | null;
  occurred_at: IsoDateTime;
}
export interface AuditVerification {
  valid: boolean;
  checked: number;
  /** The first entry whose hash does not match, if any. */
  broken_at: Uuid | null;
}

// ------------------------------------------------------------------------------------------------
// Dashboards
// ------------------------------------------------------------------------------------------------
export interface ApprovalItem {
  maintenance_request_id: Uuid;
  reference_no: string;
  title: string;
  property_name: string;
  unit_label: string | null;
  priority: Priority | null;
  recommended_vendor_name: string | null;
  recommended_total_amount: Money | null;
  quotations_count: number;
  waiting_since: IsoDateTime;
}
export interface MonthlyCollection {
  /** YYYY-MM */
  month: string;
  billed_amount: Money;
  collected_amount: Money;
}
export interface OwnerDashboard {
  properties_count: number;
  units_count: number;
  occupied_units_count: number;
  vacant_units_count: number;
  /** Rent invoices due in the current month. */
  rent_billed_amount: Money;
  rent_collected_amount: Money;
  rent_pending_amount: Money;
  overdue_amount: Money;
  overdue_invoices_count: number;
  open_maintenance_count: number;
  pending_approvals_count: number;
  expenses_month_amount: Money;
  currency: string;
  approvals: ApprovalItem[];
  recent_payments: Payment[];
  collection_by_month: MonthlyCollection[];
}
export interface ManagerTask {
  kind:
    | 'TRIAGE' | 'ASSIGN' | 'CHASE_QUOTATIONS' | 'REVIEW_QUOTATIONS' | 'VERIFY_WORK' | 'CLOSE_REQUEST'
    | 'OVERDUE_RENT' | 'TENANT_VERIFICATION';
  title: string;
  detail: string;
  entity_type: string;
  entity_id: Uuid;
  priority: Priority | null;
  due_at: IsoDateTime | null;
}
export interface ManagerDashboard {
  properties_count: number;
  units_count: number;
  occupied_units_count: number;
  open_maintenance_count: number;
  untriaged_count: number;
  awaiting_quotations_count: number;
  sla_breached_count: number;
  to_verify_count: number;
  overdue_invoices_count: number;
  overdue_amount: Money;
  currency: string;
  tasks: ManagerTask[];
}
export interface TenantDashboard {
  lease: Lease | null;
  /** The oldest unpaid invoice. */
  next_invoice: Invoice | null;
  outstanding_amount: Money;
  currency: string;
  open_requests: MaintenanceRequest[];
  recent_payments: Payment[];
}
export interface VendorDashboard {
  open_quotation_requests_count: number;
  quotations_submitted_count: number;
  active_work_orders_count: number;
  completed_jobs_count: number;
  rating_avg: number | null;
  quotation_requests: VendorQuotationRequest[];
  work_orders: WorkOrder[];
}
