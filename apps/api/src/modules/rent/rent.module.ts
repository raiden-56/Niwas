import { Body, Controller, Get, HttpCode, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit, Param, Post, Query } from '@nestjs/common';
import type { Invoice, RentCycleResult } from '@pm/types';
import { config, runsScheduler } from '../../config.js';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { AuditService } from '../../shared/kernel.js';
import { todayIn } from '../../shared/sql.js';
import { UuidPipe, parse, z, zDate, zText, zUuid } from '../../shared/validation.js';
import { PAYMENT_SELECT } from './payment.sql.js';
import { INVOICE_SELECT, RentService } from './rent.service.js';

const INVOICE_STATUSES = ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'VOID', 'WRITTEN_OFF'] as const;
const InvoiceQuery = z.object({
  status: z.enum(INVOICE_STATUSES).optional(),
  lease_id: zUuid.optional(),
  tenant_id: zUuid.optional(),
  property_id: zUuid.optional(),
});
const ReasonBody = z.object({ reason: zText(500, 3) });
const CycleBody = z.object({ as_of: zDate.optional() });

@Controller()
export class InvoiceController {
  constructor(
    private readonly db: Db,
    private readonly rent: RentService,
    private readonly audit: AuditService,
  ) {}

  @Get('invoices')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parse(InvoiceQuery, query);
    const params: unknown[] = [];
    const where = [this.rent.scope(auth, params)];
    const filter = (column: string, value: unknown) => {
      if (value === undefined) return;
      params.push(value);
      where.push(`${column} = $${params.length}`);
    };
    filter('i.status', q.status);
    filter('i.lease_id', q.lease_id);
    filter('i.tenant_id', q.tenant_id);
    filter('u.property_id', q.property_id);
    const rows = await this.db.tx(auth, (tx) => tx.query<Invoice>(`${INVOICE_SELECT} AND ${where.join(' AND ')} ORDER BY i.due_date DESC, i.invoice_no DESC LIMIT 500`, params));
    return list(rows);
  }

  @Get('invoices/:id')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.detail(tx, auth, id)));
  }

  private async detail(tx: any, auth: AuthContext, id: string): Promise<Invoice> {
    const invoice = await this.rent.load(tx, auth, id);
    invoice.lines = await this.rent.lines(tx, id);
    invoice.payments = await tx.query(`${PAYMENT_SELECT} AND pay.invoice_id = $1 ORDER BY pay.created_at DESC`, [id]);
    return invoice;
  }

  @Post('invoices/:id/waive-late-fee')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  async waive(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(ReasonBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.rent.load(tx, auth, id);
        await this.rent.waiveLateFee(tx, auth, id, reason, todayIn());
        return this.detail(tx, auth, id);
      }),
    );
  }

  @Post('invoices/:id/void')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  async void(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(ReasonBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.rent.load(tx, auth, id);
        await this.rent.voidInvoice(tx, auth, id, reason);
        return this.detail(tx, auth, id);
      }),
    );
  }

  /** Runs the daily rent job now, for the caller's organization. */
  @Post('admin/jobs/rent-cycle')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  async runCycle(@Auth() auth: AuthContext, @Body() body: unknown) {
    const { as_of } = parse(CycleBody, body);
    if (as_of && config().isProduction) throw AppError.unprocessable('VALIDATION_FAILED', 'as_of is not accepted in production.');
    const result = await this.db.tx(auth, async (tx) => {
      const outcome: RentCycleResult = await this.rent.runCycle(tx, as_of ?? todayIn());
      await this.audit.record(tx, auth, { action: 'job.rent_cycle_run', resourceType: 'ORGANIZATION', resourceId: auth.orgId, newValue: { ...outcome } });
      return outcome;
    });
    return one(result);
  }
}

/** Runs the rent job for every active organization: shortly after start, then every hour. */
@Injectable()
export class RentScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('RentScheduler');
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly rent: RentService,
  ) {}

  onModuleInit() {
    if (!runsScheduler()) return;
    this.timers.push(setTimeout(() => void this.runAll(), 15_000), setInterval(() => void this.runAll(), 60 * 60_000));
    this.timers.forEach((timer) => timer.unref());
  }

  onModuleDestroy() {
    this.timers.forEach((timer) => clearTimeout(timer));
  }

  async runAll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const orgs = (await this.db.pool.query('SELECT platform_active_org_ids() AS id')).rows.map((r) => r.id as string);
      for (const orgId of orgs) {
        try {
          const result = await this.db.tx({ orgId }, async (tx) => {
            const org = await tx.one<{ timezone: string }>('SELECT timezone FROM organizations WHERE id = app_org()');
            return this.rent.runCycle(tx, todayIn(org?.timezone));
          });
          const touched = result.invoices_issued + result.marked_overdue + result.late_fees_applied + result.leases_expired;
          if (touched > 0) this.logger.log(`Organization ${orgId}: ${JSON.stringify(result)}`);
        } catch (err) {
          // One organization's failure must not stop the others.
          this.logger.error(`Rent cycle failed for organization ${orgId}`, (err as Error).stack);
        }
      }
    } finally {
      this.running = false;
    }
  }
}

@Module({ controllers: [InvoiceController], providers: [RentService, RentScheduler], exports: [RentService] })
export class RentModule {}
