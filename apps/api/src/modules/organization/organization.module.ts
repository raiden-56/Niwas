import { Body, Controller, Get, Headers, Module, Post, Put, Query } from '@nestjs/common';
import type { Member, Organization } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { AuditService, Members, Notifier, assertVersion, ifMatchVersion, mergeSettings } from '../../shared/kernel.js';
import { parse, z, zMoney, zPhone, zText } from '../../shared/validation.js';

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const hours = z.number().int().min(1).max(2160);

const SettingsBody = z
  .object({
    manager_approval_limit_amount: zMoney,
    direct_assign_limit_amount: zMoney,
    emergency_spend_limit_amount: zMoney,
    quotation_min_count: z.number().int().min(1).max(5),
    tenant_verification_hours: z.number().int().min(1).max(720),
    invoice_lead_days: z.number().int().min(0).max(15),
    default_grace_days: z.number().int().min(0).max(30),
    sla_resolve_hours: z.object({ P1: hours, P2: hours, P3: hours, P4: hours }).partial(),
  })
  .partial();
const UpdateBody = z.object({
  name: zText(160, 2).optional(),
  gstin: z.string().trim().toUpperCase().regex(GSTIN, 'Not a valid GSTIN').nullable().optional(),
  settings: SettingsBody.optional(),
});
const InviteBody = z.object({ full_name: zText(120, 2), phone: zPhone, role: z.enum(['OWNER', 'PROPERTY_MANAGER', 'ADMIN']) });
const MembersQuery = z.object({ role: z.enum(['OWNER', 'PROPERTY_MANAGER', 'TENANT', 'VENDOR', 'ADMIN']).optional() });

const ROLE_NAMES: Record<string, string> = { OWNER: 'an owner', ADMIN: 'an administrator', PROPERTY_MANAGER: 'a property manager' };

@Controller()
@Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
export class OrganizationController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly members: Members,
    private readonly notifier: Notifier,
  ) {}

  private async load(tx: Tx): Promise<Organization> {
    const row = await tx.one<any>('SELECT id, name, type, status, currency, timezone, gstin, settings, version FROM organizations WHERE id = app_org()');
    if (!row) throw AppError.notFound('Organization');
    return { ...row, settings: mergeSettings(row.settings) };
  }

  @Get('organization')
  async get(@Auth() auth: AuthContext) {
    return one(await this.db.tx(auth, (tx) => this.load(tx)));
  }

  @Put('organization')
  @Roles('OWNER', 'ADMIN')
  async update(@Auth() auth: AuthContext, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const before = await tx.one<any>('SELECT name, gstin, settings, version FROM organizations WHERE id = app_org() FOR UPDATE');
        if (!before) throw AppError.notFound('Organization');
        assertVersion(before.version, ifMatchVersion(ifMatch));

        const current = mergeSettings(before.settings);
        const settings = input.settings
          ? { ...current, ...input.settings, sla_resolve_hours: { ...current.sla_resolve_hours, ...(input.settings.sla_resolve_hours ?? {}) } }
          : current;
        const name = input.name ?? before.name;
        const gstin = input.gstin === undefined ? before.gstin : input.gstin;

        await tx.exec('UPDATE organizations SET name = $1, gstin = $2, settings = $3, version = version + 1 WHERE id = app_org()', [
          name,
          gstin,
          JSON.stringify(settings),
        ]);
        await this.audit.record(tx, auth, {
          action: 'organization.updated',
          resourceType: 'ORGANIZATION',
          resourceId: auth.orgId,
          resourceRef: name,
          oldValue: { name: before.name, gstin: before.gstin, settings: current },
          newValue: { name, gstin, settings },
        });
        return this.load(tx);
      }),
    );
  }

  @Get('members')
  async listMembers(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { role } = parse(MembersQuery, query);
    const rows = await this.db.tx(auth, (tx) =>
      tx.query<Member>(
        `SELECT ur.user_id, u.full_name, u.phone, ur.role, ur.status, ur.joined_at
         FROM user_roles ur JOIN users u ON u.id = ur.user_id
         WHERE ur.organization_id = app_org() AND ur.status <> 'REMOVED' AND ($1::text IS NULL OR ur.role = $1)
         ORDER BY ur.role, u.full_name`,
        [role ?? null],
      ),
    );
    return list(rows);
  }

  @Post('invitations')
  @Roles('OWNER', 'ADMIN')
  async invite(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(InviteBody, body);
    const member = await this.db.tx(auth, async (tx) => {
      const userId = await this.members.ensure(tx, { fullName: input.full_name, phone: input.phone, role: input.role, invitedBy: auth.userId });
      await this.audit.record(tx, auth, {
        action: 'member.invited',
        resourceType: 'USER',
        resourceId: userId,
        resourceRef: input.full_name,
        newValue: { role: input.role },
      });
      const org = await this.load(tx);
      await this.notifier.notify(tx, {
        userIds: [userId],
        category: 'ACCOUNT',
        title: `You were added to ${org.name}`,
        body: `You can now sign in as ${ROLE_NAMES[input.role]} with this phone number.`,
      });
      return tx.one<Member>(
        `SELECT ur.user_id, u.full_name, u.phone, ur.role, ur.status, ur.joined_at
         FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.organization_id = app_org() AND ur.user_id = $1`,
        [userId],
      );
    });
    return one(member!);
  }
}

@Module({ controllers: [OrganizationController] })
export class OrganizationModule {}
