# API contract

Base path `/api/v1`. Type names refer to [`packages/types/index.d.ts`](../../packages/types/index.d.ts), which is the source of truth for shapes.

## Rules

- JSON, snake_case. Success bodies are `{ "data": T }`; lists are `{ "data": T[], "next_cursor": null }`. `204` has no body.
- Errors are `application/problem+json` (`Problem`) with a stable `code`. Field errors come in `errors[]`.
- Send `Authorization: Bearer <access_token>`. The access token lasts 15 minutes; on `401` call `POST /auth/refresh` once and retry. The refresh token is an httpOnly cookie scoped to `/api/v1/auth`, so the web app must call the API on its own origin (Next.js rewrites `/api/*` to the API).
- Money is integer paise. Dates are `YYYY-MM-DD`. Timestamps are ISO 8601 UTC.
- Optional `If-Match: "<version>"` on writes to versioned records; `412 VERSION_CONFLICT` on mismatch.
- `Idempotency-Key: <uuid>` is honoured on every `POST` and required where marked. Same key and body replays the first response; same key with a different body is `422 IDEMPOTENCY_KEY_REUSED`.
- A record outside the caller's scope is `404 NOT_FOUND`. A visible record the caller may not change is `403 FORBIDDEN`.
- Roles: `O` owner, `A` admin, `M` property manager, `T` tenant, `V` vendor. Owner and admin see the whole organization; a manager sees assigned properties; a tenant sees their own lease, invoices and requests; a vendor sees only work sent to them.

Shared error codes: `VALIDATION_FAILED` 422, `UNAUTHENTICATED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `VERSION_CONFLICT` 412, `IDEMPOTENCY_KEY_REUSED` 422, `IDEMPOTENCY_IN_PROGRESS` 409, `RATE_LIMITED` 429.

## Identity

| Method | Path | Roles | Request | Response | Notes |
|---|---|---|---|---|---|
| POST | `/auth/otp` | public | `OtpRequest` | `OtpChallenge` | 5 per hour per phone. Same answer whether or not the phone has an account. |
| POST | `/auth/register` | public | `RegisterRequest` | `Session` | Creates the user, an organization and the OWNER membership. `409 PHONE_ALREADY_REGISTERED`. |
| POST | `/auth/login` | public | `LoginRequest` | `Session` | `401 OTP_INVALID`, `401 ACCOUNT_NOT_FOUND`, `409 ORGANIZATION_REQUIRED` (detail lists memberships in `errors`). |
| POST | `/auth/refresh` | cookie | none | `Session` | Rotates the refresh token. Reuse of an old token revokes the whole family. |
| POST | `/auth/logout` | cookie | none | 204 | |
| POST | `/auth/switch-organization` | any | `SwitchOrganizationRequest` | `Session` | |
| GET | `/me` | any | | `Me` | |
| GET | `/health` | public | | `{ status, db }` | |

## Organization

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/organization` | O A M | | `Organization` |
| PUT | `/organization` | O A | `UpdateOrganizationRequest` | `Organization` |
| GET | `/members` | O A M | `?role=` | `Member[]` |
| POST | `/invitations` | O A | `InviteMemberRequest` | `Member` |

## Properties and units

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/properties` | O A M | `?status=&q=` | `Property[]` |
| POST | `/properties` | O A | `CreatePropertyRequest` | `Property` |
| GET | `/properties/{id}` | O A M | | `Property` |
| PUT | `/properties/{id}` | O A M | `UpdatePropertyRequest` | `Property` (`409 PROPERTY_INVALID_TRANSITION`) |
| GET | `/properties/{id}/units` | O A M | | `Unit[]` |
| POST | `/properties/{id}/units` | O A M | `CreateUnitRequest` | `Unit` |
| POST | `/properties/{id}/assignments` | O A | `AssignManagerRequest` | `Property` |
| DELETE | `/properties/{id}/assignments/{managerUserId}` | O A | | `Property` |
| GET | `/units` | O A M | `?occupancy_status=&property_id=` | `Unit[]` |
| GET | `/units/{id}` | O A M | | `Unit` |
| PUT | `/units/{id}` | O A M | `UpdateUnitRequest` | `Unit` |

## Tenants and leases

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/tenants` | O A M | `?status=&q=` | `Tenant[]` |
| POST | `/tenants` | O A M | `CreateTenantRequest` | `Tenant` (status INVITED; creates the sign-in for that phone) |
| GET | `/tenants/{id}` | O A M, T (self) | | `Tenant` |
| PUT | `/tenants/{id}` | O A M | `UpdateTenantRequest` | `Tenant` |
| POST | `/tenants/{id}/submit-application` | O A M, T (self) | `SubmitApplicationRequest` | `Tenant` (VERIFICATION) |
| POST | `/tenants/{id}/approve` | O A M | `TenantDecisionRequest` | `Tenant` (APPROVED) |
| POST | `/tenants/{id}/reject` | O A M | `TenantDecisionRequest` | `Tenant` (REJECTED) |
| GET | `/leases` | O A M, T (own) | `?status=&unit_id=&tenant_id=` | `Lease[]` |
| POST | `/leases` | O A M | `CreateLeaseRequest` | `Lease` (DRAFT; `422 TENANT_NOT_APPROVED`, `409 UNIT_NOT_AVAILABLE`) |
| GET | `/leases/{id}` | O A M, T (own) | | `Lease` with `schedule` |
| PUT | `/leases/{id}` | O A M | `UpdateLeaseRequest` | `Lease` (DRAFT only) |
| POST | `/leases/{id}/send-for-signature` | O A M | | `Lease` |
| POST | `/leases/{id}/sign` | O A M | | `Lease` (records that the signed agreement was received) |
| POST | `/leases/{id}/activate` | O A M | | `Lease` (`409 OVERLAP` if the unit already has a live lease for those dates) |
| POST | `/leases/{id}/notice` | O A M | `LeaseNoticeRequest` | `Lease` |
| POST | `/leases/{id}/end` | O A M | `LeaseEndRequest` | `Lease` (ENDED) |
| POST | `/leases/{id}/terminate` | O A | `LeaseEndRequest` | `Lease` (TERMINATED) |
| POST | `/leases/{id}/cancel` | O A M | `ReasonRequest` | `Lease` (before activation) |

State errors use `409 LEASE_INVALID_TRANSITION` and `409 TENANT_INVALID_TRANSITION`.

## Rent and payments

| Method | Path | Roles | Request | Response | Notes |
|---|---|---|---|---|---|
| GET | `/invoices` | O A M, T (own) | `?status=&lease_id=&tenant_id=&property_id=` | `Invoice[]` | |
| GET | `/invoices/{id}` | O A M, T (own) | | `Invoice` with `lines`, `payments` | |
| POST | `/invoices/{id}/waive-late-fee` | O A | `ReasonRequest` | `Invoice` | |
| POST | `/invoices/{id}/void` | O A | `ReasonRequest` | `Invoice` | `409 INVOICE_HAS_PAYMENTS` |
| POST | `/payments/create` | T | `CreatePaymentRequest` | `CreatePaymentResponse` | **Idempotency-Key required.** `422 AMOUNT_NOT_ALLOWED`, `409 INVOICE_ALREADY_PAID`, `502 GATEWAY_UNAVAILABLE` |
| POST | `/payments/verify` | T O A M | `VerifyPaymentRequest` | `Payment` | Current status after returning from checkout. The webhook, not this call, settles the invoice. |
| POST | `/payments/webhook` | gateway | raw body + `X-Webhook-Signature` | `{ received: true }` | HMAC-SHA256 over the raw body. Duplicate events are acknowledged and ignored. |
| GET | `/payments/history` | O A M, T (own) | `?invoice_id=&status=` | `Payment[]` | |
| GET | `/payments/{id}` | O A M, T (own) | | `Payment` | |
| POST | `/payments/offline` | O A M | `OfflinePaymentRequest` | `Payment` | Excess over the balance becomes lease credit. |
| POST | `/payments/{id}/refund` | O A | `RefundRequest` | `Payment` | `422 REFUND_EXCEEDS_PAYMENT` |
| GET | `/payments/{id}/receipt` | O A M, T (own) | | `Receipt` | `409 PAYMENT_NOT_CAPTURED` |
| GET | `/settlements` | O A | | `Settlement[]` | |
| POST | `/admin/jobs/rent-cycle` | O A | `RentCycleRequest` | `RentCycleResult` | Runs the daily rent job now. `as_of` is accepted only outside production. |
| POST | `/admin/jobs/maintenance-cycle` | O A | `{ as_of? }` | Counts of what the run did | Runs the five-minute maintenance job now (quotation and work-order deadlines, resolve-by times). Refused in production. Not yet in `@pm/types`. |

The sandbox gateway serves its own checkout page at `Checkout.checkout_url`. It exists only for development and the API refuses to start with it in production. After paying, the browser returns to `{WEB_URL}/payments/return?payment_id={id}`.

## Files

| Method | Path | Roles | Request | Response | Notes |
|---|---|---|---|---|---|
| POST | `/files/upload-url` | any | `UploadUrlRequest` | `UploadTarget` | `422 FILE_TYPE_NOT_ALLOWED`, `422 FILE_TOO_LARGE` |
| PUT | `/files/{id}/content?token=` | signed URL | raw bytes | 204 | The URL from `UploadTarget`, valid 15 minutes. |
| POST | `/files/{id}/complete` | uploader | | `FileRef` | Checks the bytes match the declared type. `422 FILE_NOT_CLEAN` |
| GET | `/files/{id}/download-url` | any with access | | `DownloadUrl` | Signed, valid 5 minutes. |
| GET | `/files/{id}/content?token=` | signed URL | | bytes | |

## Vendors

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/vendors` | O A M | `?category=&status=` | `Vendor[]` |
| POST | `/vendors` | O A M | `CreateVendorRequest` | `Vendor` (creates the sign-in for that phone) |
| GET | `/vendors/{id}` | O A M | | `Vendor` |
| PUT | `/vendors/{id}` | O A M | `UpdateVendorRequest` | `Vendor` |
| POST | `/vendors/{id}/ratings` | O A M | `RateVendorRequest` | `Vendor` |

## Maintenance

| Method | Path | Roles | Request | Response | Transition |
|---|---|---|---|---|---|
| GET | `/maintenance` | O A M, T (own) | `?status=&priority=&property_id=&open=true` | `MaintenanceRequest[]` | |
| POST | `/maintenance` | O A M T | `CreateMaintenanceRequest` | `MaintenanceDetail` | to CREATED |
| GET | `/maintenance/{id}` | O A M, T (own), V (invited or assigned) | | `MaintenanceDetail` | |
| PUT | `/maintenance/{id}` | raiser, O A M | `UpdateMaintenanceRequest` | `MaintenanceDetail` | while CREATED |
| POST | `/maintenance/{id}/triage` | O A M | `TriageRequest` | `MaintenanceDetail` | CREATED to TRIAGED |
| POST | `/maintenance/{id}/assign` | O A M | `AssignRequest` | `MaintenanceDetail` | TRIAGED to ASSIGNED; with `vendor_id` also issues a work order (`422 DIRECT_ASSIGN_LIMIT_EXCEEDED`) |
| POST | `/maintenance/{id}/quotation-request` | O A M | `QuotationRequestRequest` | `MaintenanceDetail` | ASSIGNED to QUOTATION_REQUIRED (`422 QUOTATION_MIN_VENDORS`) |
| GET | `/maintenance/{id}/quotations` | O A M | | `QuotationComparison` | |
| POST | `/maintenance/{id}/submit-for-approval` | O A M | `SubmitForApprovalRequest` | `MaintenanceDetail` | QUOTATION_RECEIVED to OWNER_APPROVAL (`422 QUOTATION_MIN_NOT_MET`, `422 JUSTIFICATION_REQUIRED`) |
| POST | `/maintenance/{id}/approve` | O A, M within limit | `ApproveRequest` | `MaintenanceDetail` | to APPROVED, issues the work order (`403 APPROVAL_LIMIT_EXCEEDED`, `422 JUSTIFICATION_REQUIRED`) |
| POST | `/maintenance/{id}/reject` | O A | `ReasonRequest` | `MaintenanceDetail` | OWNER_APPROVAL to QUOTATION_REQUIRED |
| POST | `/maintenance/{id}/start` | O A M | `StartWorkRequest` | `MaintenanceDetail` | on behalf of the vendor; to WORK_IN_PROGRESS |
| POST | `/maintenance/{id}/complete` | O A M | `CompleteWorkRequest` | `MaintenanceDetail` | on behalf of the vendor; to COMPLETED |
| POST | `/maintenance/{id}/hold` | O A M | `ReasonRequest` | `MaintenanceDetail` | WORK_IN_PROGRESS to ON_HOLD |
| POST | `/maintenance/{id}/resume` | O A M | | `MaintenanceDetail` | ON_HOLD to WORK_IN_PROGRESS |
| POST | `/maintenance/{id}/verify` | T (raiser), O A M | `VerifyRequest` | `MaintenanceDetail` | COMPLETED to VERIFIED |
| POST | `/maintenance/{id}/reopen` | T (raiser), O A M | `ReasonRequest` | `MaintenanceDetail` | COMPLETED to WORK_IN_PROGRESS, work order to REWORK |
| POST | `/maintenance/{id}/close` | O A M | `CloseRequest` | `MaintenanceDetail` | VERIFIED to CLOSED; records the expense (`422 ACTUAL_COST_REQUIRED`, `409 VARIATION_PENDING`) |
| POST | `/maintenance/{id}/cancel` | raiser while CREATED, O A M | `ReasonRequest` | `MaintenanceDetail` | to CANCELLED |
| GET | `/maintenance/{id}/comments` | any with access | | `MaintenanceComment[]` | filtered by visibility |
| POST | `/maintenance/{id}/comments` | any with access | `CreateCommentRequest` | `MaintenanceComment` | |
| POST | `/maintenance/{id}/attachments` | any with access | `AddAttachmentRequest` | `MaintenanceAttachment` | |

Invalid moves are `409 MAINTENANCE_INVALID_TRANSITION`. The system never selects a quotation by itself: `QuotationComparison` only marks facts (lowest, fastest, longest warranty), and choosing anything other than the lowest total needs a written reason.

## Quotations (vendor side)

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/quotation-requests` | V | `?status=` | `VendorQuotationRequest[]` |
| GET | `/quotation-requests/{id}` | V | | `VendorQuotationRequest` (marks SENT as VIEWED) |
| POST | `/quotation-requests/{id}/decline` | V | `ReasonRequest` | `VendorQuotationRequest` |
| POST | `/quotations` | V | `CreateQuotationRequest` | `Quotation` (DRAFT) |
| GET | `/quotations/{id}` | V (own), O A M | | `Quotation` |
| PUT | `/quotations/{id}` | V (own) | `UpdateQuotationRequest` | `Quotation` (DRAFT only) |
| POST | `/quotations/{id}/submit` | V (own) | | `Quotation` (SUBMITTED; `409 QUOTATION_WINDOW_CLOSED`) |
| POST | `/quotations/{id}/revise` | V (own) | | `Quotation` (new DRAFT revision; the old one is SUPERSEDED when the new one is submitted) |
| POST | `/quotations/{id}/withdraw` | V (own) | `ReasonRequest` | `Quotation` |

Amounts are computed by the server from the items. A vendor can never read another vendor's quotation.

## Work orders

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/work-orders` | V (own), O A M | `?status=` | `WorkOrder[]` |
| GET | `/work-orders/{id}` | V (own), O A M | | `WorkOrder` |
| POST | `/work-orders/{id}/accept` | V | `AcceptWorkOrderRequest` | `WorkOrder` |
| POST | `/work-orders/{id}/decline` | V | `ReasonRequest` | `WorkOrder` (request returns to QUOTATION_RECEIVED) |
| POST | `/work-orders/{id}/schedule` | V | `ScheduleWorkOrderRequest` | `WorkOrder` |
| POST | `/work-orders/{id}/start` | V | `StartWorkRequest` | `WorkOrder` (`422 EVIDENCE_REQUIRED`) |
| POST | `/work-orders/{id}/complete` | V | `CompleteWorkRequest` | `WorkOrder` (`422 EVIDENCE_REQUIRED`) |
| POST | `/work-orders/{id}/variations` | V | `VariationRequest` | `WorkOrder` |
| POST | `/work-orders/{id}/variations/{variationId}/approve` | O A, M within limit | `VariationDecisionRequest` | `WorkOrder` |
| POST | `/work-orders/{id}/variations/{variationId}/reject` | O A M | `VariationDecisionRequest` | `WorkOrder` |
| POST | `/work-orders/{id}/record-payment` | O A M | `RecordVendorPaymentRequest` | `WorkOrder` |

Invalid moves are `409 WORK_ORDER_INVALID_TRANSITION`.

## Expenses

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/expenses` | O A M | `?property_id=&category=` | `Expense[]` |
| POST | `/expenses` | O A M | `CreateExpenseRequest` | `Expense` |
| GET | `/expenses/{id}` | O A M | | `Expense` |
| PUT | `/expenses/{id}` | O A M | `UpdateExpenseRequest` | `Expense` |
| POST | `/expenses/{id}/void` | O A | `ReasonRequest` | `Expense` |

## Notifications, audit, dashboards

| Method | Path | Roles | Request | Response |
|---|---|---|---|---|
| GET | `/notifications` | any | `?unread=true` | `NotificationList` |
| POST | `/notifications/{id}/read` | any | | 204 |
| POST | `/notifications/read-all` | any | | 204 |
| GET | `/audit-logs` | O A | `?resource_type=&resource_id=&action=` | `AuditLog[]` |
| GET | `/audit-logs/verify` | O A | | `AuditVerification` |
| GET | `/dashboards/owner` | O A | | `OwnerDashboard` |
| GET | `/dashboards/manager` | M | | `ManagerDashboard` |
| GET | `/dashboards/tenant` | T | | `TenantDashboard` |
| GET | `/dashboards/vendor` | V | | `VendorDashboard` |
