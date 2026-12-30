import { Injectable, Logger } from '@nestjs/common';
import type { OrgSettings, Role } from '@pm/types';
import type { AuthContext } from './auth.js';
import { Tx } from './db.js';
import { AppError } from './errors.js';
import { canonicalJson, sha256, uuidv7 } from './ids.js';

// ---------------------------------------------------------------------------------------------
// Reference numbers
// ---------------------------------------------------------------------------------------------

/** Prefixes with a year in the number (MR-2026-000123). The rest are PR-000012. */
const YEARLY = new Set(['MR', 'INV', 'PAY', 'RCT', 'WO', 'QT', 'EXP', 'LS']);

/**
 * Next human-readable reference for the transaction's organization.
 * The counter row is locked by the upsert, so two transactions cannot get the same number;
 * a rolled-back transaction leaves no gap.
 */
export async function nextReference(tx: Tx, prefix: string): Promise<string> {
  const yearly = YEARLY.has(prefix);
  const year = yearly ? new Date().getUTCFullYear() : 0;
  const row = await tx.one<{ last_value: number }>(
    `INSERT INTO reference_sequences (organization_id, prefix, year, last_value)
     VALUES (app_org(), $1, $2, 1)
     ON CONFLICT (organization_id, prefix, year)
     DO UPDATE SET last_value = reference_sequences.last_value + 1
     RETURNING last_value`,
    [prefix, year],
  );
  const serial = String(row!.last_value).padStart(6, '0');
  return yearly ? `${prefix}-${year}-${serial}` : `${prefix}-${serial}`;
}

// ---------------------------------------------------------------------------------------------
// Organization settings
// ---------------------------------------------------------------------------------------------

export const DEFAULT_SETTINGS: OrgSettings = {
  manager_approval_limit_amount: 1000000, // Rs 10,000
  direct_assign_limit_amount: 500000, // Rs 5,000
  emergency_spend_limit_amount: 1500000, // Rs 15,000
  quotation_min_count: 2,
  tenant_verification_hours: 72,
  invoice_lead_days: 5,
  default_grace_days: 5,
  sla_resolve_hours: { P1: 24, P2: 72, P3: 168, P4: 504 },
};

export function mergeSettings(stored: Partial<OrgSettings> | null | undefined): OrgSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...(stored ?? {}),
    sla_resolve_hours: { ...DEFAULT_SETTINGS.sla_resolve_hours, ...(stored?.sla_resolve_hours ?? {}) },
  };
}

export async function orgSettings(tx: Tx): Promise<OrgSettings> {
  const row = await tx.one<{ settings: Partial<OrgSettings> }>('SELECT settings FROM organizations WHERE id = app_org()');
  return mergeSettings(row?.settings);
}

// ---------------------------------------------------------------------------------------------
// Optimistic locking
// ---------------------------------------------------------------------------------------------

/** Parses an If-Match header ("3" or W/"3"). Returns undefined when the header is absent. */
export function ifMatchVersion(header: unknown): number | undefined {
  if (typeof header !== 'string' || header.trim() === '') return undefined;
  const match = /^(?:W\/)?"?(\d+)"?$/.exec(header.trim());
  if (!match) throw AppError.unprocessable('VALIDATION_FAILED', 'If-Match must be a record version.');
  return Number(match[1]);
}

/** Throws 412 when the caller supplied a version and it is not the current one. */
export function assertVersion(current: number, expected: number | undefined): void {
  if (expected !== undefined && expected !== current) throw AppError.versionConflict();
}

// ---------------------------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------------------------

export interface AuditEntry {
  action: string;
  resourceType: string;
  resourceId: string;
  resourceRef?: string | null;
  oldValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  reason?: string | null;
}

/** Who did it. Pass the request's AuthContext, or one of the non-user actors. */
export type Actor = AuthContext | { system: true } | { webhook: string };

export function auditHash(prevHash: string, entry: Record<string, unknown>): string {
  return sha256(`${prevHash}|${canonicalJson(entry)}`);
}

@Injectable()
export class AuditService {
  /**
   * Appends an audit entry inside the caller's transaction, so the entry exists exactly when the
   * change does. Each entry carries the hash of the previous one for its organization; altering or
   * removing any row breaks the chain, which GET /audit-logs/verify detects.
   */
  async record(tx: Tx, actor: Actor, entry: AuditEntry): Promise<void> {
    await tx.exec(
      `INSERT INTO audit_chain_heads (organization_id) VALUES (app_org()) ON CONFLICT (organization_id) DO NOTHING`,
    );
    const head = await tx.one<{ last_hash: string }>(
      'SELECT last_hash FROM audit_chain_heads WHERE organization_id = app_org() FOR UPDATE',
    );
    if (!head) throw new Error('Audit entry written outside an organization scope.');

    const isUser = 'userId' in actor;
    const id = uuidv7();
    const occurredAt = new Date().toISOString();
    const hashed = {
      id,
      organization_id: tx.scope.orgId,
      actor_type: isUser ? 'USER' : 'system' in actor ? 'SYSTEM' : 'WEBHOOK',
      actor_user_id: isUser ? actor.userId : null,
      action: entry.action,
      resource_type: entry.resourceType,
      resource_id: entry.resourceId,
      old_value: entry.oldValue ?? null,
      new_value: entry.newValue ?? null,
      reason: entry.reason ?? null,
      occurred_at: occurredAt,
    };
    const rowHash = auditHash(head.last_hash, hashed);

    await tx.exec(
      `INSERT INTO audit_logs (id, organization_id, actor_type, actor_user_id, actor_role, action, resource_type,
                               resource_id, resource_ref, old_value, new_value, reason, ip, user_agent, request_id,
                               occurred_at, prev_hash, row_hash)
       VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        id,
        hashed.actor_type,
        hashed.actor_user_id,
        isUser ? actor.role : 'webhook' in actor ? actor.webhook : null,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.resourceRef ?? null,
        entry.oldValue ? JSON.stringify(entry.oldValue) : null,
        entry.newValue ? JSON.stringify(entry.newValue) : null,
        entry.reason ?? null,
        isUser ? (actor.ip ?? null) : null,
        isUser ? (actor.userAgent ?? null) : null,
        isUser ? (actor.requestId ?? null) : null,
        occurredAt,
        head.last_hash,
        rowHash,
      ],
    );
    await tx.exec('UPDATE audit_chain_heads SET last_hash = $1, updated_at = now() WHERE organization_id = app_org()', [rowHash]);
  }
}

// ---------------------------------------------------------------------------------------------
// Domain events (transactional outbox)
// ---------------------------------------------------------------------------------------------

export interface DomainEvent {
  id: string;
  organization_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  occurred_at: string;
}

@Injectable()
export class Events {
  /**
   * Records an event in the same transaction as the change that caused it. The relay publishes it
   * after commit, so an event is never lost and never describes a change that was rolled back.
   */
  async emit(tx: Tx, eventType: string, aggregateType: string, aggregateId: string, payload: Record<string, unknown> = {}): Promise<string> {
    const id = uuidv7();
    await tx.exec(
      `INSERT INTO outbox_events (id, organization_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, app_org(), $2, $3, $4, $5)`,
      [id, aggregateType, aggregateId, eventType, JSON.stringify(payload)],
    );
    return id;
  }
}

// ---------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------

export interface NotifyInput {
  userIds: (string | null | undefined)[];
  category: 'RENT' | 'MAINTENANCE' | 'QUOTATION' | 'INSPECTION' | 'DOCUMENT' | 'ACCOUNT';
  title: string;
  body: string;
  entityType?: string;
  entityId?: string;
  priority?: 'NORMAL' | 'HIGH';
  /** Pass a stable id to make a repeated call a no-op (for scheduled reminders). */
  eventId?: string;
}

@Injectable()
export class Notifier {
  private readonly logger = new Logger('Notifier');

  constructor(private readonly events: Events) {}

  /**
   * Writes in-app notifications in the caller's transaction and queues one event for the external
   * channels (SMS, WhatsApp, e-mail, push). Those channels are console adapters in this build.
   */
  async notify(tx: Tx, input: NotifyInput): Promise<void> {
    const userIds = [...new Set(input.userIds.filter((id): id is string => !!id))];
    if (userIds.length === 0) return;
    const eventId = input.eventId ?? uuidv7();
    for (const userId of userIds) {
      await tx.exec(
        `INSERT INTO notifications (id, organization_id, user_id, event_id, category, title, body, entity_type, entity_id, priority)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (event_id, user_id) DO NOTHING`,
        [uuidv7(), userId, eventId, input.category, input.title, input.body, input.entityType ?? null, input.entityId ?? null, input.priority ?? 'NORMAL'],
      );
    }
    await this.events.emit(tx, 'notification.queued', 'NOTIFICATION', eventId, {
      user_ids: userIds,
      category: input.category,
      title: input.title,
      priority: input.priority ?? 'NORMAL',
    });
  }

  /** Active owners and admins of the organization. */
  async ownerIds(tx: Tx): Promise<string[]> {
    const rows = await tx.query<{ user_id: string }>(
      `SELECT user_id FROM user_roles WHERE organization_id = app_org() AND role IN ('OWNER','ADMIN') AND status = 'ACTIVE'`,
    );
    return rows.map((r) => r.user_id);
  }

  /** Managers currently assigned to a property. Falls back to the owners when there are none. */
  async managerIds(tx: Tx, propertyId: string): Promise<string[]> {
    const rows = await tx.query<{ manager_user_id: string }>(
      'SELECT manager_user_id FROM property_assignments WHERE property_id = $1 AND ends_on IS NULL',
      [propertyId],
    );
    return rows.length > 0 ? rows.map((r) => r.manager_user_id) : this.ownerIds(tx);
  }

  async tenantUserId(tx: Tx, tenantId: string | null | undefined): Promise<string | null> {
    if (!tenantId) return null;
    return (await tx.one<{ user_id: string | null }>('SELECT user_id FROM tenants WHERE id = $1', [tenantId]))?.user_id ?? null;
  }

  async vendorUserId(tx: Tx, vendorId: string | null | undefined): Promise<string | null> {
    if (!vendorId) return null;
    return (await tx.one<{ user_id: string | null }>('SELECT user_id FROM vendors WHERE id = $1', [vendorId]))?.user_id ?? null;
  }
}

// ---------------------------------------------------------------------------------------------
// Access control
// ---------------------------------------------------------------------------------------------

export const STAFF: Role[] = ['OWNER', 'ADMIN', 'PROPERTY_MANAGER'];
export const OWNERS: Role[] = ['OWNER', 'ADMIN'];
export const isStaff = (auth: AuthContext) => STAFF.includes(auth.role);
export const isOwner = (auth: AuthContext) => OWNERS.includes(auth.role);

@Injectable()
export class Access {
  /**
   * SQL condition limiting `column` (a property id) to the properties the caller may see.
   * Row-level security already limits everything to the organization; this narrows it by role:
   * owners and admins see every property, a manager only assigned ones, tenants and vendors none.
   * Pushes its parameters onto `params`.
   */
  propertyFilter(auth: AuthContext, column: string, params: unknown[]): string {
    if (isOwner(auth)) return 'TRUE';
    if (auth.role === 'PROPERTY_MANAGER') {
      params.push(auth.userId);
      return `${column} IN (SELECT pa.property_id FROM property_assignments pa
                            WHERE pa.manager_user_id = $${params.length} AND pa.ends_on IS NULL)`;
    }
    return 'FALSE';
  }

  /** 404 unless the caller is staff with this property in scope. */
  async assertProperty(tx: Tx, auth: AuthContext, propertyId: string): Promise<void> {
    const params: unknown[] = [propertyId];
    const filter = this.propertyFilter(auth, 'p.id', params);
    const row = await tx.one(`SELECT 1 FROM properties p WHERE p.id = $1 AND p.deleted_at IS NULL AND ${filter}`, params);
    if (!row) throw AppError.notFound('Property');
  }

  /** The tenant record of a caller whose role is TENANT. */
  async tenantOf(tx: Tx, auth: AuthContext): Promise<{ id: string; full_name: string; status: string }> {
    const row =
      auth.role === 'TENANT'
        ? await tx.one<{ id: string; full_name: string; status: string }>(
            'SELECT id, full_name, status FROM tenants WHERE user_id = $1 AND deleted_at IS NULL',
            [auth.userId],
          )
        : null;
    if (!row) throw AppError.forbidden('This action is for tenants.');
    return row;
  }

  /** The vendor record of a caller whose role is VENDOR. */
  async vendorOf(tx: Tx, auth: AuthContext): Promise<{ id: string; business_name: string; status: string }> {
    const row =
      auth.role === 'VENDOR'
        ? await tx.one<{ id: string; business_name: string; status: string }>(
            'SELECT id, business_name, status FROM vendors WHERE user_id = $1 AND deleted_at IS NULL',
            [auth.userId],
          )
        : null;
    if (!row) throw AppError.forbidden('This action is for vendors.');
    if (row.status === 'SUSPENDED' || row.status === 'BLOCKED') throw AppError.forbidden('This vendor account is not active.');
    return row;
  }
}

// ---------------------------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------------------------

@Injectable()
export class Members {
  /**
   * Finds or creates the user for a phone number and gives them a role in the current organization.
   * A person has one role per organization; asking for a different one is refused.
   */
  async ensure(tx: Tx, input: { fullName: string; phone: string; role: Role; invitedBy?: string | null }): Promise<string> {
    let user = await tx.one<{ id: string; status: string }>('SELECT id, status FROM users WHERE phone = $1 AND deleted_at IS NULL', [input.phone]);
    if (!user) {
      user = { id: uuidv7(), status: 'ACTIVE' };
      await tx.exec('INSERT INTO users (id, full_name, phone) VALUES ($1, $2, $3)', [user.id, input.fullName, input.phone]);
    }
    const existing = await tx.one<{ role: Role }>(
      'SELECT role FROM user_roles WHERE organization_id = app_org() AND user_id = $1',
      [user.id],
    );
    if (existing && existing.role !== input.role) {
      throw AppError.conflict('USER_HAS_OTHER_ROLE', 'This phone number already belongs to a member of this organization with a different role.');
    }
    if (!existing) {
      await tx.exec(
        `INSERT INTO user_roles (id, organization_id, user_id, role, status, invited_by, joined_at)
         VALUES ($1, app_org(), $2, $3, 'ACTIVE', $4, now())`,
        [uuidv7(), user.id, input.role, input.invitedBy ?? null],
      );
    }
    return user.id;
  }
}

/** A lower bound on rupee amounts in messages: 2600000 -> "Rs 26,000". For notification text only. */
export function rupees(paise: number): string {
  return `Rs ${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(paise / 100)}`;
}
