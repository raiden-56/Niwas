import { Body, Controller, Get, Headers, HttpCode, Module, Param, Post, Put, Query } from '@nestjs/common';
import type { Lease, LeaseAction, RentScheduleItem } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { formatDate, rentPeriods } from '../../shared/dates.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, Notifier, assertVersion, ifMatchVersion, isOwner, isStaff, nextReference, orgSettings, rupees } from '../../shared/kernel.js';
import { pick, setClause, todayIn } from '../../shared/sql.js';
import { UuidPipe, parse, z, zDate, zMoney, zPositiveMoney, zText, zUuid } from '../../shared/validation.js';
import { RentModule } from '../rent/rent.module.js';
import { RentService } from '../rent/rent.service.js';
import { TenantController } from './tenant.controller.js';

const LEASE_STATUSES = ['DRAFT', 'PENDING_SIGNATURE', 'SIGNED', 'ACTIVE', 'NOTICE_PERIOD', 'ENDED', 'TERMINATED', 'EXPIRED', 'CANCELLED'] as const;

/** Lease state machine (specification section 21). */
const TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['PENDING_SIGNATURE', 'CANCELLED'],
  PENDING_SIGNATURE: ['DRAFT', 'SIGNED', 'CANCELLED'],
  SIGNED: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['NOTICE_PERIOD', 'EXPIRED', 'ENDED', 'TERMINATED'],
  NOTICE_PERIOD: ['ACTIVE', 'ENDED', 'TERMINATED'],
  EXPIRED: ['ENDED'],
};

const Terms = {
  start_date: zDate,
  end_date: zDate,
  rent_amount: zPositiveMoney,
  maintenance_charge_amount: zMoney.optional(),
  security_deposit_amount: zMoney.optional(),
  rent_due_day: z.number().int().min(1).max(28),
  grace_days: z.number().int().min(0).max(30).optional(),
  late_fee_type: z.enum(['NONE', 'FLAT', 'PER_DAY', 'PERCENT']).optional(),
  late_fee_value: z.number().int().min(0).max(10_000_000_00).optional(),
  late_fee_cap_amount: zMoney.nullish(),
  partial_payment_allowed: z.boolean().optional(),
  min_partial_amount: zPositiveMoney.nullish(),
  notice_period_days: z.number().int().min(0).max(365).optional(),
};
const CreateBody = z.object({ unit_id: zUuid, tenant_id: zUuid, ...Terms });
const UpdateBody = z.object(Terms).partial();
const NoticeBody = z.object({ notice_given_on: zDate, move_out_date: zDate });
const EndBody = z.object({ reason: zText(500, 3), end_date: zDate.optional() });
const ReasonBody = z.object({ reason: zText(500, 3) });
const ListQuery = z.object({ status: z.enum(LEASE_STATUSES).optional(), unit_id: zUuid.optional(), tenant_id: zUuid.optional() });

const TERM_COLUMNS = Object.keys(Terms);

export const LEASE_SELECT = `
  SELECT l.id, l.reference_no, l.status, l.unit_id, p.name || ' / ' || u.unit_number AS unit_label, u.property_id,
         p.name AS property_name, l.primary_tenant_id AS tenant_id, t.full_name AS tenant_name, l.start_date, l.end_date,
         l.rent_amount, l.maintenance_charge_amount, l.security_deposit_amount, l.deposit_received_amount, l.currency,
         l.rent_due_day, l.grace_days, l.late_fee_type, l.late_fee_value, l.late_fee_cap_amount, l.partial_payment_allowed,
         l.min_partial_amount, l.notice_period_days, l.notice_given_on, l.move_out_date, l.credit_balance_amount,
         l.activated_at, l.ended_at, l.end_reason, l.version
  FROM leases l
  JOIN units u ON u.id = l.unit_id
  JOIN properties p ON p.id = u.property_id
  JOIN tenants t ON t.id = l.primary_tenant_id
  WHERE TRUE`;

function checkTerms(terms: { start_date: string; end_date: string; rent_amount: number; late_fee_type?: string; late_fee_value?: number; partial_payment_allowed?: boolean; min_partial_amount?: number | null }) {
  const errors: { field: string; code: string; message: string }[] = [];
  if (terms.end_date <= terms.start_date) errors.push({ field: 'end_date', code: 'INVALID', message: 'The end date must be after the start date' });
  if (terms.late_fee_type === 'PERCENT' && (terms.late_fee_value ?? 0) > 10000) errors.push({ field: 'late_fee_value', code: 'INVALID', message: 'A percentage fee cannot exceed 100%' });
  if (terms.late_fee_type && terms.late_fee_type !== 'NONE' && !terms.late_fee_value) errors.push({ field: 'late_fee_value', code: 'REQUIRED', message: 'Enter the late fee' });
  if (terms.min_partial_amount && terms.min_partial_amount > terms.rent_amount) errors.push({ field: 'min_partial_amount', code: 'INVALID', message: 'The minimum part payment cannot exceed the rent' });
  if (errors.length > 0) throw AppError.unprocessable('VALIDATION_FAILED', 'The lease terms are not valid.', errors);
}

@Controller('leases')
export class LeaseController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
    private readonly rent: RentService,
  ) {}

  private scope(auth: AuthContext, params: unknown[]): string {
    if (auth.role === 'TENANT') {
      params.push(auth.userId);
      return `t.user_id = $${params.length}`;
    }
    return this.access.propertyFilter(auth, 'u.property_id', params);
  }

  /** What the caller may do next. Tenants can read their lease but not change it. */
  private actions(auth: AuthContext, status: string): LeaseAction[] {
    if (!isStaff(auth)) return [];
    const owner = isOwner(auth);
    switch (status) {
      case 'DRAFT':
        return ['edit', 'send_for_signature', 'cancel'];
      case 'PENDING_SIGNATURE':
        return ['sign', 'cancel'];
      case 'SIGNED':
        return ['activate', 'cancel'];
      case 'ACTIVE':
        return owner ? ['notice', 'end', 'terminate'] : ['notice', 'end'];
      case 'NOTICE_PERIOD':
        return owner ? ['end', 'terminate'] : ['end'];
      case 'EXPIRED':
        return ['end'];
      default:
        return [];
    }
  }

  private async load(tx: Tx, auth: AuthContext, id: string, withSchedule = true): Promise<Lease> {
    const params: unknown[] = [id];
    const row = await tx.one<Lease>(`${LEASE_SELECT} AND l.id = $1 AND ${this.scope(auth, params)}`, params);
    if (!row) throw AppError.notFound('Lease');
    row.allowed_actions = this.actions(auth, row.status);
    if (withSchedule) {
      row.schedule = await tx.query<RentScheduleItem>(
        'SELECT id, period_start, period_end, due_date, rent_amount, other_charges_amount, status, invoice_id FROM rent_schedules WHERE lease_id = $1 ORDER BY period_start',
        [id],
      );
    }
    return row;
  }

  /** Locks the lease and checks the caller may see it and that the move is allowed. */
  private async lockFor(tx: Tx, auth: AuthContext, id: string, to: string, verb: string): Promise<any> {
    await this.load(tx, auth, id, false);
    const lease = await tx.one<any>('SELECT * FROM leases WHERE id = $1 FOR UPDATE', [id]);
    if (!TRANSITIONS[lease.status]?.includes(to)) throw AppError.invalidTransition('LEASE', lease.status, verb);
    return lease;
  }

  private async transition(tx: Tx, auth: AuthContext, lease: any, to: string, action: string, extra: Record<string, unknown> = {}, reason?: string): Promise<void> {
    const params: unknown[] = [];
    const { sets } = setClause({ status: to, ...extra }, ['status', 'notice_given_on', 'move_out_date', 'activated_at', 'ended_at', 'end_reason'], params);
    params.push(auth.userId, lease.id);
    await tx.exec(`UPDATE leases SET ${sets.join(', ')}, updated_by = $${params.length - 1}, version = version + 1 WHERE id = $${params.length}`, params);
    await this.audit.record(tx, auth, {
      action,
      resourceType: 'LEASE',
      resourceId: lease.id,
      resourceRef: lease.reference_no,
      oldValue: { status: lease.status },
      newValue: { status: to, ...extra },
      reason,
    });
  }

  private async tenantUser(tx: Tx, tenantId: string): Promise<string | null> {
    return this.notifier.tenantUserId(tx, tenantId);
  }

  // -- Reading ----------------------------------------------------------------------------------

  @Get()
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parse(ListQuery, query);
    const params: unknown[] = [];
    const where = [this.scope(auth, params)];
    for (const [column, value] of [['l.status', q.status], ['l.unit_id', q.unit_id], ['l.primary_tenant_id', q.tenant_id]] as const) {
      if (value === undefined) continue;
      params.push(value);
      where.push(`${column} = $${params.length}`);
    }
    const rows = await this.db.tx(auth, (tx) => tx.query<Lease>(`${LEASE_SELECT} AND ${where.join(' AND ')} ORDER BY l.start_date DESC, l.reference_no DESC LIMIT 500`, params));
    return list(rows.map((row) => ({ ...row, allowed_actions: this.actions(auth, row.status) })));
  }

  @Get(':id')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.load(tx, auth, id)));
  }

  // -- Drafting ---------------------------------------------------------------------------------

  @Post()
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(CreateBody, body);
    checkTerms(input);
    return one(
      await this.db.tx(auth, async (tx) => {
        const unit = await tx.one<any>(
          `SELECT u.id, u.property_id, u.occupancy_status, u.currency, p.status AS property_status
           FROM units u JOIN properties p ON p.id = u.property_id WHERE u.id = $1 AND u.deleted_at IS NULL`,
          [input.unit_id],
        );
        if (!unit) throw AppError.unprocessable('VALIDATION_FAILED', 'Choose a unit.', [{ field: 'unit_id', code: 'NOT_FOUND', message: 'Unit not found' }]);
        await this.access.assertProperty(tx, auth, unit.property_id);
        if (unit.property_status !== 'ACTIVE') throw AppError.unprocessable('PROPERTY_NOT_ACTIVE', 'Activate the property before leasing its units.');
        if (unit.occupancy_status !== 'VACANT') throw AppError.conflict('UNIT_NOT_AVAILABLE', 'This unit is not vacant.');

        const tenant = await tx.one<any>('SELECT id, status FROM tenants WHERE id = $1 AND deleted_at IS NULL', [input.tenant_id]);
        if (!tenant) throw AppError.unprocessable('VALIDATION_FAILED', 'Choose a tenant.', [{ field: 'tenant_id', code: 'NOT_FOUND', message: 'Tenant not found' }]);
        if (!['APPROVED', 'ACTIVE'].includes(tenant.status)) throw AppError.unprocessable('TENANT_NOT_APPROVED', 'The tenant\'s application must be approved before a lease is drafted.');

        const settings = await orgSettings(tx);
        const id = uuidv7();
        const reference = await nextReference(tx, 'LS');
        await tx.exec(
          `INSERT INTO leases (id, organization_id, reference_no, unit_id, primary_tenant_id, status, start_date, end_date, rent_amount,
                               maintenance_charge_amount, security_deposit_amount, currency, rent_due_day, grace_days, late_fee_type,
                               late_fee_value, late_fee_cap_amount, partial_payment_allowed, min_partial_amount, notice_period_days,
                               created_by, updated_by)
           VALUES ($1, app_org(), $2, $3, $4, 'DRAFT', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $19)`,
          [id, reference, input.unit_id, input.tenant_id, input.start_date, input.end_date, input.rent_amount,
           input.maintenance_charge_amount ?? 0, input.security_deposit_amount ?? 0, unit.currency, input.rent_due_day,
           input.grace_days ?? settings.default_grace_days, input.late_fee_type ?? 'NONE', input.late_fee_value ?? 0,
           input.late_fee_cap_amount ?? null, input.partial_payment_allowed ?? false, input.min_partial_amount ?? null,
           input.notice_period_days ?? 30, auth.userId],
        );
        await tx.exec(`INSERT INTO lease_tenants (organization_id, lease_id, tenant_id, role) VALUES (app_org(), $1, $2, 'PRIMARY')`, [id, input.tenant_id]);
        await this.audit.record(tx, auth, { action: 'lease.created', resourceType: 'LEASE', resourceId: id, resourceRef: reference, newValue: input });
        return this.load(tx, auth, id);
      }),
    );
  }

  @Put(':id')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  async update(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.load(tx, auth, id, false);
        const before = await tx.one<any>('SELECT * FROM leases WHERE id = $1 FOR UPDATE', [id]);
        assertVersion(before.version, ifMatchVersion(ifMatch));
        if (before.status !== 'DRAFT') throw AppError.invalidTransition('LEASE', before.status, 'edit the terms');
        checkTerms({ ...pick(before, TERM_COLUMNS), ...input } as any);
        const params: unknown[] = [];
        const { sets, changed } = setClause(input, TERM_COLUMNS, params);
        if (sets.length > 0) {
          params.push(auth.userId, id);
          await tx.exec(`UPDATE leases SET ${sets.join(', ')}, updated_by = $${params.length - 1}, version = version + 1 WHERE id = $${params.length}`, params);
          await this.audit.record(tx, auth, {
            action: 'lease.updated',
            resourceType: 'LEASE',
            resourceId: id,
            resourceRef: before.reference_no,
            oldValue: pick(before, Object.keys(changed)),
            newValue: changed,
          });
        }
        return this.load(tx, auth, id);
      }),
    );
  }

  // -- Signing and activation -------------------------------------------------------------------

  @Post(':id/send-for-signature')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async sendForSignature(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(
      await this.db.tx(auth, async (tx) => {
        const lease = await this.lockFor(tx, auth, id, 'PENDING_SIGNATURE', 'send it for signature');
        // The unit is held for this tenant from now on.
        const reserved = await tx.exec(`UPDATE units SET occupancy_status = 'RESERVED', version = version + 1 WHERE id = $1 AND occupancy_status = 'VACANT'`, [lease.unit_id]);
        if (reserved !== 1) throw AppError.conflict('UNIT_NOT_AVAILABLE', 'This unit is no longer vacant.');
        await this.transition(tx, auth, lease, 'PENDING_SIGNATURE', 'lease.sent_for_signature');
        await this.notifier.notify(tx, {
          userIds: [await this.tenantUser(tx, lease.primary_tenant_id)],
          category: 'DOCUMENT',
          title: 'Your lease agreement is ready to sign',
          body: `Lease ${lease.reference_no}: ${rupees(lease.rent_amount)} a month from ${formatDate(lease.start_date)}.`,
          entityType: 'LEASE',
          entityId: id,
        });
        return this.load(tx, auth, id);
      }),
    );
  }

  @Post(':id/sign')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async sign(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(
      await this.db.tx(auth, async (tx) => {
        const lease = await this.lockFor(tx, auth, id, 'SIGNED', 'mark it signed');
        // From SIGNED onwards the database refuses a second live lease overlapping these dates on the unit.
        await this.transition(tx, auth, lease, 'SIGNED', 'lease.signed');
        return this.load(tx, auth, id);
      }),
    );
  }

  @Post(':id/activate')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async activate(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(
      await this.db.tx(auth, async (tx) => {
        const lease = await this.lockFor(tx, auth, id, 'ACTIVE', 'activate it');
        await this.transition(tx, auth, lease, 'ACTIVE', 'lease.activated', { activated_at: new Date() });

        for (const period of rentPeriods(lease.start_date, lease.end_date, lease.rent_amount, lease.maintenance_charge_amount, lease.rent_due_day)) {
          await tx.exec(
            `INSERT INTO rent_schedules (id, organization_id, lease_id, period_start, period_end, due_date, rent_amount, other_charges_amount)
             VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7) ON CONFLICT (lease_id, period_start) DO NOTHING`,
            [uuidv7(), id, period.period_start, period.period_end, period.due_date, period.rent_amount, period.other_charges_amount],
          );
        }
        await tx.exec(`UPDATE units SET occupancy_status = 'OCCUPIED', version = version + 1 WHERE id = $1`, [lease.unit_id]);
        await tx.exec(`UPDATE tenants SET status = 'ACTIVE', version = version + 1 WHERE id = $1`, [lease.primary_tenant_id]);
        // Bill whatever is already due, so the tenant sees the first invoice straight away.
        await this.rent.issueDueInvoices(tx, todayIn(), id);
        await this.notifier.notify(tx, {
          userIds: [await this.tenantUser(tx, lease.primary_tenant_id)],
          category: 'DOCUMENT',
          title: 'Your lease is active',
          body: `Lease ${lease.reference_no} runs from ${formatDate(lease.start_date)} to ${formatDate(lease.end_date)}.`,
          entityType: 'LEASE',
          entityId: id,
        });
        return this.load(tx, auth, id);
      }),
    );
  }

  // -- Ending -----------------------------------------------------------------------------------

  @Post(':id/notice')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async notice(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const input = parse(NoticeBody, body);
    if (input.move_out_date < input.notice_given_on) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'The move-out date cannot be before the notice date.', [{ field: 'move_out_date', code: 'INVALID', message: 'Must be on or after the notice date' }]);
    }
    return one(
      await this.db.tx(auth, async (tx) => {
        const lease = await this.lockFor(tx, auth, id, 'NOTICE_PERIOD', 'record notice');
        await this.transition(tx, auth, lease, 'NOTICE_PERIOD', 'lease.notice_given', input);
        await tx.exec(`UPDATE units SET occupancy_status = 'NOTICE', version = version + 1 WHERE id = $1`, [lease.unit_id]);
        await tx.exec(`UPDATE tenants SET status = 'NOTICE_PERIOD', version = version + 1 WHERE id = $1`, [lease.primary_tenant_id]);
        // Rent periods that start after the move-out date will never be billed.
        await tx.exec(`UPDATE rent_schedules SET status = 'CANCELLED' WHERE lease_id = $1 AND status = 'SCHEDULED' AND period_start > $2`, [id, input.move_out_date]);
        await this.notifier.notify(tx, {
          userIds: [await this.tenantUser(tx, lease.primary_tenant_id), ...(await this.notifier.ownerIds(tx))],
          category: 'DOCUMENT',
          title: `Notice recorded on lease ${lease.reference_no}`,
          body: `Move-out date: ${formatDate(input.move_out_date)}.`,
          entityType: 'LEASE',
          entityId: id,
        });
        return this.load(tx, auth, id);
      }),
    );
  }

  private async finish(auth: AuthContext, id: string, body: unknown, to: 'ENDED' | 'TERMINATED'): Promise<Lease> {
    const input = parse(EndBody, body);
    return this.db.tx(auth, async (tx) => {
      const lease = await this.lockFor(tx, auth, id, to, to === 'ENDED' ? 'end it' : 'terminate it');
      await this.transition(tx, auth, lease, to, to === 'ENDED' ? 'lease.ended' : 'lease.terminated', { ended_at: new Date(), end_reason: input.reason, move_out_date: input.end_date ?? todayIn() }, input.reason);
      await tx.exec(`UPDATE rent_schedules SET status = 'CANCELLED' WHERE lease_id = $1 AND status = 'SCHEDULED'`, [id]);
      await tx.exec(`UPDATE units SET occupancy_status = 'VACANT', version = version + 1 WHERE id = $1`, [lease.unit_id]);
      await tx.exec(
        `UPDATE tenants SET status = 'VACATED', version = version + 1
         WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM leases o WHERE o.primary_tenant_id = $1 AND o.id <> $2 AND o.status IN ('SIGNED','ACTIVE','NOTICE_PERIOD'))`,
        [lease.primary_tenant_id, id],
      );
      await this.notifier.notify(tx, {
        userIds: [await this.tenantUser(tx, lease.primary_tenant_id), ...(await this.notifier.ownerIds(tx))],
        category: 'DOCUMENT',
        title: `Lease ${lease.reference_no} has ${to === 'ENDED' ? 'ended' : 'been terminated'}`,
        body: 'Any unpaid invoices remain payable.',
        entityType: 'LEASE',
        entityId: id,
      });
      return this.load(tx, auth, id);
    });
  }

  @Post(':id/end')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async end(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.finish(auth, id, body, 'ENDED'));
  }

  @Post(':id/terminate')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(200)
  async terminate(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.finish(auth, id, body, 'TERMINATED'));
  }

  @Post(':id/cancel')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async cancel(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const { reason } = parse(ReasonBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const lease = await this.lockFor(tx, auth, id, 'CANCELLED', 'cancel it');
        await this.transition(tx, auth, lease, 'CANCELLED', 'lease.cancelled', { end_reason: reason }, reason);
        await tx.exec(`UPDATE units SET occupancy_status = 'VACANT', version = version + 1 WHERE id = $1 AND occupancy_status = 'RESERVED'`, [lease.unit_id]);
        return this.load(tx, auth, id);
      }),
    );
  }
}

@Module({ imports: [RentModule], controllers: [TenantController, LeaseController] })
export class TenancyModule {}
