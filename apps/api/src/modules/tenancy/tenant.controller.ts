import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { Tenant } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, Members, Notifier, assertVersion, ifMatchVersion, isOwner, isStaff, nextReference } from '../../shared/kernel.js';
import { pick, setClause } from '../../shared/sql.js';
import { UuidPipe, parse, z, zOptionalText, zPhone, zText } from '../../shared/validation.js';

const TENANT_STATUSES = ['INVITED', 'APPLICATION', 'VERIFICATION', 'APPROVED', 'ACTIVE', 'NOTICE_PERIOD', 'VACATED', 'REJECTED', 'WITHDRAWN'] as const;
const zEmail = z.string().trim().toLowerCase().email().max(200).nullish().transform((v) => v ?? null);

const CreateBody = z.object({ full_name: zText(120, 2), phone: zPhone, email: zEmail });
const UpdateBody = z
  .object({
    full_name: zText(120, 2),
    email: zEmail,
    employer_name: zOptionalText(160),
    emergency_contact_name: zOptionalText(120),
    emergency_contact_phone: zOptionalText(20),
    permanent_address: zOptionalText(500),
  })
  .partial();
const ApplicationBody = z.object({
  id_type: z.enum(['AADHAAR', 'PAN', 'PASSPORT', 'DRIVING_LICENCE', 'VOTER_ID']),
  // Only the last four characters are accepted and stored; the full number is never collected.
  id_last4: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4}$/, 'Enter only the last 4 characters'),
  employer_name: zOptionalText(160),
  emergency_contact_name: zOptionalText(120),
  emergency_contact_phone: zOptionalText(20),
  permanent_address: zOptionalText(500),
});
const DecisionBody = z.object({ note: zOptionalText(500) });
const ListQuery = z.object({ status: z.enum(TENANT_STATUSES).optional(), q: z.string().trim().max(80).optional() });

const TENANT_COLUMNS = ['full_name', 'email', 'employer_name', 'emergency_contact_name', 'emergency_contact_phone', 'permanent_address'];

const TENANT_SELECT = `
  SELECT t.id, t.reference_no, t.full_name, t.phone, t.email, t.status, t.kyc_status, t.id_type, t.id_last4, t.employer_name,
         t.emergency_contact_name, t.emergency_contact_phone, t.permanent_address, t.verification_note, t.version, t.created_at,
         (SELECT json_build_object('id', l.id, 'reference_no', l.reference_no, 'unit_label', p.name || ' / ' || u.unit_number)
          FROM leases l JOIN units u ON u.id = l.unit_id JOIN properties p ON p.id = u.property_id
          WHERE l.primary_tenant_id = t.id AND l.status IN ('ACTIVE','NOTICE_PERIOD')
          ORDER BY l.start_date DESC LIMIT 1) AS current_lease
  FROM tenants t
  WHERE t.deleted_at IS NULL`;

@Controller('tenants')
export class TenantController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly members: Members,
    private readonly notifier: Notifier,
  ) {}

  /**
   * Who may see a tenant: owners and admins all of them; a manager those renting one of their
   * properties plus applicants who have no lease yet; a tenant only themselves.
   */
  private scope(auth: AuthContext, params: unknown[]): string {
    if (isOwner(auth)) return 'TRUE';
    if (auth.role === 'PROPERTY_MANAGER') {
      const managed = this.access.propertyFilter(auth, 'u2.property_id', params);
      return `(NOT EXISTS (SELECT 1 FROM leases l2 WHERE l2.primary_tenant_id = t.id)
               OR EXISTS (SELECT 1 FROM leases l2 JOIN units u2 ON u2.id = l2.unit_id WHERE l2.primary_tenant_id = t.id AND ${managed}))`;
    }
    if (auth.role === 'TENANT') {
      params.push(auth.userId);
      return `t.user_id = $${params.length}`;
    }
    return 'FALSE';
  }

  private async load(tx: Tx, auth: AuthContext, id: string): Promise<Tenant> {
    const params: unknown[] = [id];
    const row = await tx.one<Tenant>(`${TENANT_SELECT} AND t.id = $1 AND ${this.scope(auth, params)}`, params);
    if (!row) throw AppError.notFound('Tenant');
    return row;
  }

  @Get()
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { status, q } = parse(ListQuery, query);
    const params: unknown[] = [];
    const where = [this.scope(auth, params)];
    if (status) {
      params.push(status);
      where.push(`t.status = $${params.length}`);
    }
    if (q) {
      params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`);
      where.push(`(t.full_name ILIKE $${params.length} OR t.phone ILIKE $${params.length} OR t.reference_no ILIKE $${params.length})`);
    }
    const rows = await this.db.tx(auth, (tx) => tx.query<Tenant>(`${TENANT_SELECT} AND ${where.join(' AND ')} ORDER BY t.full_name LIMIT 500`, params));
    return list(rows);
  }

  @Post()
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(CreateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const userId = await this.members.ensure(tx, { fullName: input.full_name, phone: input.phone, role: 'TENANT', invitedBy: auth.userId });
        const id = uuidv7();
        const reference = await nextReference(tx, 'TN');
        await tx.exec(
          `INSERT INTO tenants (id, organization_id, user_id, reference_no, full_name, phone, email, status, created_by, updated_by)
           VALUES ($1, app_org(), $2, $3, $4, $5, $6, 'INVITED', $7, $7)`,
          [id, userId, reference, input.full_name, input.phone, input.email, auth.userId],
        );
        await this.audit.record(tx, auth, { action: 'tenant.created', resourceType: 'TENANT', resourceId: id, resourceRef: reference, newValue: { full_name: input.full_name } });
        await this.notifier.notify(tx, {
          userIds: [userId],
          category: 'ACCOUNT',
          title: 'Complete your tenant application',
          body: 'Sign in with this phone number and fill in your details so your application can be verified.',
          entityType: 'TENANT',
          entityId: id,
        });
        return this.load(tx, auth, id);
      }),
    );
  }

  @Get(':id')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.load(tx, auth, id)));
  }

  @Put(':id')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  async update(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.load(tx, auth, id);
        const before = await tx.one<any>('SELECT * FROM tenants WHERE id = $1 FOR UPDATE', [id]);
        assertVersion(before.version, ifMatchVersion(ifMatch));
        const params: unknown[] = [];
        const { sets, changed } = setClause(input, TENANT_COLUMNS, params);
        if (sets.length > 0) {
          params.push(auth.userId, id);
          await tx.exec(`UPDATE tenants SET ${sets.join(', ')}, updated_by = $${params.length - 1}, version = version + 1 WHERE id = $${params.length}`, params);
          // Field names only: personal details do not belong in the audit trail.
          await this.audit.record(tx, auth, { action: 'tenant.updated', resourceType: 'TENANT', resourceId: id, resourceRef: before.reference_no, newValue: { fields: Object.keys(changed) } });
        }
        return this.load(tx, auth, id);
      }),
    );
  }

  @Post(':id/submit-application')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER', 'TENANT')
  @HttpCode(200)
  async submitApplication(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const input = parse(ApplicationBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.load(tx, auth, id);
        const before = await tx.one<any>('SELECT reference_no, full_name, status FROM tenants WHERE id = $1 FOR UPDATE', [id]);
        if (!['INVITED', 'APPLICATION'].includes(before.status)) throw AppError.invalidTransition('TENANT', before.status, 'submit the application');
        await tx.exec(
          `UPDATE tenants SET status = 'VERIFICATION', kyc_status = 'PENDING', id_type = $2, id_last4 = $3,
                  employer_name = COALESCE($4, employer_name), emergency_contact_name = COALESCE($5, emergency_contact_name),
                  emergency_contact_phone = COALESCE($6, emergency_contact_phone), permanent_address = COALESCE($7, permanent_address),
                  updated_by = $8, version = version + 1
           WHERE id = $1`,
          [id, input.id_type, input.id_last4, input.employer_name, input.emergency_contact_name, input.emergency_contact_phone, input.permanent_address, auth.userId],
        );
        await this.audit.record(tx, auth, {
          action: 'tenant.application_submitted',
          resourceType: 'TENANT',
          resourceId: id,
          resourceRef: before.reference_no,
          oldValue: { status: before.status },
          newValue: { status: 'VERIFICATION', id_type: input.id_type },
        });
        if (!isStaff(auth)) {
          await this.notifier.notify(tx, {
            userIds: await this.notifier.ownerIds(tx),
            category: 'ACCOUNT',
            title: `${before.full_name} submitted a tenant application`,
            body: 'Review the details and approve or reject the application.',
            entityType: 'TENANT',
            entityId: id,
          });
        }
        return this.load(tx, auth, id);
      }),
    );
  }

  private async decide(auth: AuthContext, id: string, body: unknown, approve: boolean): Promise<Tenant> {
    const { note } = parse(DecisionBody, body);
    if (!approve && !note) throw AppError.unprocessable('VALIDATION_FAILED', 'Say why the application is rejected.', [{ field: 'note', code: 'REQUIRED', message: 'A reason is required' }]);
    return this.db.tx(auth, async (tx) => {
      await this.load(tx, auth, id);
      const before = await tx.one<any>('SELECT reference_no, status, user_id FROM tenants WHERE id = $1 FOR UPDATE', [id]);
      const allowed = approve ? ['VERIFICATION'] : ['INVITED', 'APPLICATION', 'VERIFICATION'];
      if (!allowed.includes(before.status)) throw AppError.invalidTransition('TENANT', before.status, approve ? 'approve the application' : 'reject the application');
      const status = approve ? 'APPROVED' : 'REJECTED';
      await tx.exec('UPDATE tenants SET status = $2, kyc_status = $3, verification_note = $4, updated_by = $5, version = version + 1 WHERE id = $1', [
        id,
        status,
        approve ? 'VERIFIED' : 'FAILED',
        note,
        auth.userId,
      ]);
      await this.audit.record(tx, auth, {
        action: approve ? 'tenant.approved' : 'tenant.rejected',
        resourceType: 'TENANT',
        resourceId: id,
        resourceRef: before.reference_no,
        oldValue: { status: before.status },
        newValue: { status },
        reason: note,
      });
      await this.notifier.notify(tx, {
        userIds: [before.user_id],
        category: 'ACCOUNT',
        title: approve ? 'Your application was approved' : 'Your application was not approved',
        body: approve ? 'Your lease will be prepared next.' : 'Contact the property manager for details.',
        entityType: 'TENANT',
        entityId: id,
      });
      return this.load(tx, auth, id);
    });
  }

  @Post(':id/approve')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async approve(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.decide(auth, id, body, true));
  }

  @Post(':id/reject')
  @Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
  @HttpCode(200)
  async reject(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.decide(auth, id, body, false));
  }
}
