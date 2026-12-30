import { Body, Controller, HttpCode, Injectable, Logger, OnModuleDestroy, OnModuleInit, Post } from '@nestjs/common';
import { config, runsScheduler } from '../../config.js';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { one } from '../../shared/http.js';
import { AuditService, orgSettings, type Actor } from '../../shared/kernel.js';
import { parse, z } from '../../shared/validation.js';
import { MaintenanceService } from './maintenance.service.js';
import { zDateTime, type QuotationRow } from './ops.common.js';
import { OpsCore } from './ops.core.js';

/** What one run of the maintenance cycle did in one organization. */
export interface MaintenanceCycleResult {
  as_of: string;
  sla_breached: number;
  auto_verified: number;
  quotation_requests_expired: number;
}

const SYSTEM: Actor = { system: true };
const CycleBody = z.object({ as_of: zDateTime.optional() });

/**
 * Housekeeping that no person triggers. Every five minutes, for each active organization:
 *   - flags requests that missed their resolution time,
 *   - confirms completed work the tenant has not answered within the organization's limit,
 *   - closes quotation requests whose deadline has passed.
 * It never touches the choice between quotations. Safe to run twice: each step changes only rows
 * that still need it, and rows another run holds are skipped.
 */
@Injectable()
export class MaintenanceCycle implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('MaintenanceCycle');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly core: OpsCore,
    private readonly maintenance: MaintenanceService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    if (!runsScheduler()) return;
    this.timer = setInterval(() => void this.tick(), 5 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const orgs = (await this.db.pool.query('SELECT platform_active_org_ids() AS id')).rows.map((row) => row.id as string);
      for (const orgId of orgs) {
        try {
          const result = await this.db.tx({ orgId }, (tx) => this.run(tx, new Date()));
          if (result.sla_breached + result.auto_verified + result.quotation_requests_expired > 0) {
            this.logger.log(`${orgId}: ${result.sla_breached} SLA breached, ${result.auto_verified} confirmed automatically, ${result.quotation_requests_expired} quotation requests expired`);
          }
        } catch (err) {
          // One organization's failure must not stop the others.
          this.logger.error(`Maintenance cycle failed for ${orgId}`, (err as Error).stack);
        }
      }
    } catch (err) {
      this.logger.error('Maintenance cycle failed', (err as Error).stack);
    } finally {
      this.running = false;
    }
  }

  /** Runs the cycle for the transaction's organization as if the time were `asOf`. */
  async run(tx: Tx, asOf: Date): Promise<MaintenanceCycleResult> {
    const settings = await orgSettings(tx);

    // 1. Missed resolution time: still unresolved when it passed, or resolved after it.
    const breached = await tx.query<{ id: string; reference_no: string; title: string; property_id: string; assigned_manager_user_id: string | null; sla_resolve_due_at: Date }>(
      `UPDATE maintenance_requests SET sla_breached = true, version = version + 1
       WHERE NOT sla_breached AND sla_resolve_due_at < $1 AND status NOT IN ('CLOSED','CANCELLED')
         AND (completed_at IS NULL OR completed_at > sla_resolve_due_at)
       RETURNING id, reference_no, title, property_id, assigned_manager_user_id, sla_resolve_due_at`,
      [asOf],
    );
    for (const req of breached) {
      await this.audit.record(tx, SYSTEM, {
        action: 'maintenance.sla_breached',
        resourceType: 'MAINTENANCE_REQUEST',
        resourceId: req.id,
        resourceRef: req.reference_no,
        oldValue: { sla_breached: false },
        newValue: { sla_breached: true, sla_resolve_due_at: req.sla_resolve_due_at },
      });
      await this.core.notify(tx, SYSTEM, {
        userIds: await this.core.managerIds(tx, req),
        category: 'MAINTENANCE',
        title: `${req.reference_no} is past its resolution time`,
        body: `"${req.title}" was not resolved in time.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
        priority: 'HIGH',
      });
    }

    // 2. Completed work nobody confirmed in time is confirmed by the system.
    const waiting = await tx.query<{ id: string }>(
      `SELECT id FROM maintenance_requests
       WHERE status = 'COMPLETED' AND completed_at < $1::timestamptz - make_interval(hours => $2::int)
       ORDER BY completed_at FOR UPDATE SKIP LOCKED`,
      [asOf, settings.tenant_verification_hours],
    );
    let verified = 0;
    for (const { id } of waiting) {
      const req = await this.core.lockRequest(tx, id);
      if (req.status !== 'COMPLETED') continue;
      await this.maintenance.verifyRequest(tx, SYSTEM, req, { reason: 'Confirmed automatically' });
      await this.core.notify(tx, SYSTEM, {
        userIds: [await this.core.tenantOrRaiser(tx, req)],
        category: 'MAINTENANCE',
        title: 'Work confirmed automatically',
        body: `We did not hear from you about "${req.title}" (${req.reference_no}), so the work was confirmed. Tell your property manager if something is not right.`,
        entityType: 'MAINTENANCE_REQUEST',
        entityId: req.id,
      });
      verified += 1;
    }

    // 3. Quotation requests nobody answered by the deadline.
    const expired = await tx.query<{ id: string; reference_no: string; old_status: string }>(
      `UPDATE quotation_requests qr SET status = 'EXPIRED'
       FROM maintenance_requests mr, (SELECT id, status FROM quotation_requests WHERE status IN ('SENT','VIEWED') AND respond_by < $1 FOR UPDATE SKIP LOCKED) due
       WHERE qr.id = due.id AND mr.id = qr.maintenance_request_id
       RETURNING qr.id, mr.reference_no, due.status AS old_status`,
      [asOf],
    );
    for (const row of expired) {
      await this.audit.record(tx, SYSTEM, {
        action: 'quotation_request.expired',
        resourceType: 'QUOTATION_REQUEST',
        resourceId: row.id,
        resourceRef: row.reference_no,
        oldValue: { status: row.old_status },
        newValue: { status: 'EXPIRED' },
      });
    }
    if (expired.length > 0) {
      const drafts = await tx.query<QuotationRow>(`SELECT * FROM quotations WHERE quotation_request_id = ANY($1::uuid[]) AND status = 'DRAFT' FOR UPDATE`, [
        expired.map((row) => row.id),
      ]);
      for (const draft of drafts) await this.core.moveQuotation(tx, SYSTEM, draft, 'EXPIRED', 'expire', 'quotation.expired', { reason: 'The time to respond has passed.' });
    }

    return { as_of: asOf.toISOString(), sla_breached: breached.length, auto_verified: verified, quotation_requests_expired: expired.length };
  }
}

@Controller('admin/jobs')
export class JobsController {
  constructor(
    private readonly db: Db,
    private readonly cycle: MaintenanceCycle,
    private readonly audit: AuditService,
  ) {}

  /** Runs the maintenance cycle now for the caller's organization. `as_of` is accepted only outside production. */
  @Post('maintenance-cycle')
  @HttpCode(200)
  @Roles('OWNER', 'ADMIN')
  async maintenanceCycle(@Auth() auth: AuthContext, @Body() body: unknown) {
    const { as_of: asOf } = parse(CycleBody, body);
    if (asOf && config().isProduction) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [{ field: 'as_of', code: 'NOT_ALLOWED', message: 'as_of cannot be used in production.' }]);
    }
    const result = await this.db.tx(auth, async (tx) => {
      const counts = await this.cycle.run(tx, asOf ?? new Date());
      await this.audit.record(tx, auth, {
        action: 'maintenance_cycle.run',
        resourceType: 'ORGANIZATION',
        resourceId: auth.orgId,
        newValue: { ...counts },
      });
      return counts;
    });
    return one(result);
  }
}
