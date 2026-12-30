import { Body, Controller, Delete, Get, Headers, Module, Param, Post, Put, Query } from '@nestjs/common';
import type { Property, Unit } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, Notifier, assertVersion, ifMatchVersion, isOwner, nextReference } from '../../shared/kernel.js';
import { pick, setClause } from '../../shared/sql.js';
import { UuidPipe, parse, z, zMoney, zOptionalText, zText, zUuid } from '../../shared/validation.js';

const PROPERTY_TYPES = ['APARTMENT', 'INDEPENDENT_HOUSE', 'VILLA', 'BUILDING', 'COMMERCIAL'] as const;
const PROPERTY_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
const UNIT_TYPES = ['STUDIO', '1BHK', '2BHK', '3BHK', '4BHK_PLUS', 'ROOM', 'SHOP', 'OFFICE'] as const;
const OCCUPANCY = ['VACANT', 'RESERVED', 'OCCUPIED', 'NOTICE', 'UNDER_MAINTENANCE', 'INACTIVE'] as const;
const MANUAL_OCCUPANCY = ['VACANT', 'UNDER_MAINTENANCE', 'INACTIVE'] as const;

/** Property state machine (specification section 21). */
const PROPERTY_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['ACTIVE'],
  ACTIVE: ['INACTIVE'],
  INACTIVE: ['ACTIVE', 'ARCHIVED'],
  ARCHIVED: ['INACTIVE'],
};

const PropertyFields = {
  name: zText(160, 2),
  type: z.enum(PROPERTY_TYPES),
  address_line1: zText(200, 3),
  address_line2: zOptionalText(200),
  locality: zOptionalText(120),
  city: zText(80, 2),
  state_code: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Use the two-letter state code'),
  postal_code: z.string().trim().regex(/^[0-9]{6}$/, 'Enter a 6-digit PIN code'),
};
const CreateProperty = z.object(PropertyFields);
const UpdateProperty = z.object({ ...PropertyFields, status: z.enum(PROPERTY_STATUSES) }).partial();
const PropertyQuery = z.object({ status: z.enum(PROPERTY_STATUSES).optional(), q: z.string().trim().max(80).optional() });

const UnitFields = {
  unit_number: zText(20),
  type: z.enum(UNIT_TYPES),
  floor_level: z.number().int().min(-5).max(200).nullish(),
  bedrooms: z.number().int().min(0).max(20).nullish(),
  bathrooms: z.number().int().min(0).max(20).nullish(),
  carpet_area_sqft: z.number().positive().max(999999).nullish(),
  furnishing: z.enum(['UNFURNISHED', 'SEMI_FURNISHED', 'FURNISHED']).nullish(),
  expected_rent_amount: zMoney.nullish(),
};
const CreateUnit = z.object(UnitFields);
const UpdateUnit = z.object({ ...UnitFields, occupancy_status: z.enum(MANUAL_OCCUPANCY) }).partial();
const UnitQuery = z.object({ occupancy_status: z.enum(OCCUPANCY).optional(), property_id: zUuid.optional() });
const AssignBody = z.object({ manager_user_id: zUuid, role: z.enum(['PRIMARY', 'SECONDARY']) });

const PROPERTY_COLUMNS = ['name', 'type', 'address_line1', 'address_line2', 'locality', 'city', 'state_code', 'postal_code', 'status'];
const UNIT_COLUMNS = ['unit_number', 'type', 'floor_level', 'bedrooms', 'bathrooms', 'carpet_area_sqft', 'furnishing', 'expected_rent_amount', 'occupancy_status'];

const PROPERTY_SELECT = `
  SELECT p.id, p.reference_no, p.name, p.type, p.status, p.address_line1, p.address_line2, p.locality, p.city,
         p.state_code, p.postal_code, p.version, p.created_at,
         (SELECT count(*)::int FROM units u WHERE u.property_id = p.id AND u.deleted_at IS NULL) AS units_count,
         (SELECT count(*)::int FROM units u WHERE u.property_id = p.id AND u.deleted_at IS NULL
            AND u.occupancy_status IN ('OCCUPIED','NOTICE')) AS occupied_units_count,
         COALESCE((SELECT json_agg(json_build_object('user_id', pa.manager_user_id, 'full_name', mu.full_name, 'role', pa.role) ORDER BY pa.role, mu.full_name)
                   FROM property_assignments pa JOIN users mu ON mu.id = pa.manager_user_id
                   WHERE pa.property_id = p.id AND pa.ends_on IS NULL), '[]'::json) AS managers
  FROM properties p
  WHERE p.deleted_at IS NULL`;

const UNIT_SELECT = `
  SELECT u.id, u.property_id, p.name AS property_name, u.unit_number, u.type, u.floor_level, u.bedrooms, u.bathrooms,
         u.carpet_area_sqft, u.furnishing, u.expected_rent_amount, u.currency, u.occupancy_status, u.version,
         (SELECT json_build_object('id', l.id, 'reference_no', l.reference_no, 'tenant_name', t.full_name)
          FROM leases l JOIN tenants t ON t.id = l.primary_tenant_id
          WHERE l.unit_id = u.id AND l.status IN ('ACTIVE','NOTICE_PERIOD') LIMIT 1) AS current_lease
  FROM units u JOIN properties p ON p.id = u.property_id
  WHERE u.deleted_at IS NULL AND p.deleted_at IS NULL`;

@Controller()
@Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
export class PropertyController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
  ) {}

  private async loadProperty(tx: Tx, auth: AuthContext, id: string): Promise<Property> {
    const params: unknown[] = [id];
    const row = await tx.one<Property>(`${PROPERTY_SELECT} AND p.id = $1 AND ${this.access.propertyFilter(auth, 'p.id', params)}`, params);
    if (!row) throw AppError.notFound('Property');
    return row;
  }

  private async loadUnit(tx: Tx, auth: AuthContext, id: string): Promise<Unit> {
    const params: unknown[] = [id];
    const row = await tx.one<Unit>(`${UNIT_SELECT} AND u.id = $1 AND ${this.access.propertyFilter(auth, 'u.property_id', params)}`, params);
    if (!row) throw AppError.notFound('Unit');
    return row;
  }

  // -- Properties -------------------------------------------------------------------------------

  @Get('properties')
  async listProperties(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { status, q } = parse(PropertyQuery, query);
    const params: unknown[] = [];
    const where = [this.access.propertyFilter(auth, 'p.id', params)];
    if (status) {
      params.push(status);
      where.push(`p.status = $${params.length}`);
    } else {
      where.push(`p.status <> 'ARCHIVED'`);
    }
    if (q) {
      params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`);
      where.push(`(p.name ILIKE $${params.length} OR p.city ILIKE $${params.length} OR p.reference_no ILIKE $${params.length})`);
    }
    const rows = await this.db.tx(auth, (tx) => tx.query<Property>(`${PROPERTY_SELECT} AND ${where.join(' AND ')} ORDER BY p.name`, params));
    return list(rows);
  }

  @Post('properties')
  @Roles('OWNER', 'ADMIN')
  async createProperty(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(CreateProperty, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const id = uuidv7();
        const reference = await nextReference(tx, 'PR');
        await tx.exec(
          `INSERT INTO properties (id, organization_id, reference_no, name, type, status, address_line1, address_line2, locality,
                                   city, state_code, postal_code, created_by, updated_by)
           VALUES ($1, app_org(), $2, $3, $4, 'DRAFT', $5, $6, $7, $8, $9, $10, $11, $11)`,
          [id, reference, input.name, input.type, input.address_line1, input.address_line2, input.locality, input.city, input.state_code, input.postal_code, auth.userId],
        );
        await this.audit.record(tx, auth, { action: 'property.created', resourceType: 'PROPERTY', resourceId: id, resourceRef: reference, newValue: input });
        return this.loadProperty(tx, auth, id);
      }),
    );
  }

  @Get('properties/:id')
  async getProperty(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.loadProperty(tx, auth, id)));
  }

  @Put('properties/:id')
  async updateProperty(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateProperty, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.access.assertProperty(tx, auth, id);
        const before = await tx.one<any>('SELECT * FROM properties WHERE id = $1 FOR UPDATE', [id]);
        assertVersion(before.version, ifMatchVersion(ifMatch));

        if (input.status && input.status !== before.status) {
          if (!isOwner(auth)) throw AppError.forbidden('Only an owner or administrator can change a property\'s status.');
          if (!PROPERTY_TRANSITIONS[before.status]?.includes(input.status)) {
            throw AppError.invalidTransition('PROPERTY', before.status, `move it to ${input.status}`);
          }
          if (input.status !== 'ACTIVE') {
            const live = await tx.one(
              `SELECT 1 FROM leases l JOIN units u ON u.id = l.unit_id
               WHERE u.property_id = $1 AND l.status IN ('SIGNED','ACTIVE','NOTICE_PERIOD') LIMIT 1`,
              [id],
            );
            if (live) throw AppError.conflict('PROPERTY_HAS_ACTIVE_LEASES', 'End the leases on this property before taking it out of service.');
          }
        }

        const params: unknown[] = [];
        const { sets, changed } = setClause(input, PROPERTY_COLUMNS, params);
        if (sets.length > 0) {
          params.push(auth.userId, id);
          await tx.exec(
            `UPDATE properties SET ${sets.join(', ')}, updated_by = $${params.length - 1}, version = version + 1 WHERE id = $${params.length}`,
            params,
          );
          await this.audit.record(tx, auth, {
            action: input.status && input.status !== before.status ? 'property.status_changed' : 'property.updated',
            resourceType: 'PROPERTY',
            resourceId: id,
            resourceRef: before.reference_no,
            oldValue: pick(before, Object.keys(changed)),
            newValue: changed,
          });
        }
        return this.loadProperty(tx, auth, id);
      }),
    );
  }

  @Post('properties/:id/assignments')
  @Roles('OWNER', 'ADMIN')
  async assignManager(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const input = parse(AssignBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const property = await this.loadProperty(tx, auth, id);
        const manager = await tx.one(
          `SELECT 1 FROM user_roles WHERE organization_id = app_org() AND user_id = $1 AND role = 'PROPERTY_MANAGER' AND status = 'ACTIVE'`,
          [input.manager_user_id],
        );
        if (!manager) throw AppError.unprocessable('NOT_A_PROPERTY_MANAGER', 'Choose an active property manager of this organization.');

        // One primary manager per property: the previous primary steps down to secondary.
        if (input.role === 'PRIMARY') {
          await tx.exec(
            `UPDATE property_assignments SET role = 'SECONDARY'
             WHERE property_id = $1 AND role = 'PRIMARY' AND ends_on IS NULL AND manager_user_id <> $2`,
            [id, input.manager_user_id],
          );
        }
        const updated = await tx.exec(
          'UPDATE property_assignments SET role = $3 WHERE property_id = $1 AND manager_user_id = $2 AND ends_on IS NULL',
          [id, input.manager_user_id, input.role],
        );
        if (updated === 0) {
          await tx.exec(
            `INSERT INTO property_assignments (id, organization_id, property_id, manager_user_id, role, assigned_by)
             VALUES ($1, app_org(), $2, $3, $4, $5)`,
            [uuidv7(), id, input.manager_user_id, input.role, auth.userId],
          );
          await this.notifier.notify(tx, {
            userIds: [input.manager_user_id],
            category: 'ACCOUNT',
            title: 'A property was assigned to you',
            body: `${property.name} (${property.reference_no}) is now in your portfolio.`,
            entityType: 'PROPERTY',
            entityId: id,
          });
        }
        await this.audit.record(tx, auth, {
          action: 'property.manager_assigned',
          resourceType: 'PROPERTY',
          resourceId: id,
          resourceRef: property.reference_no,
          newValue: input,
        });
        return this.loadProperty(tx, auth, id);
      }),
    );
  }

  @Delete('properties/:id/assignments/:managerUserId')
  @Roles('OWNER', 'ADMIN')
  async unassignManager(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Param('managerUserId', UuidPipe) managerUserId: string) {
    return one(
      await this.db.tx(auth, async (tx) => {
        const property = await this.loadProperty(tx, auth, id);
        const ended = await tx.exec(
          'UPDATE property_assignments SET ends_on = CURRENT_DATE WHERE property_id = $1 AND manager_user_id = $2 AND ends_on IS NULL',
          [id, managerUserId],
        );
        if (ended === 0) throw AppError.notFound('Assignment');
        await this.audit.record(tx, auth, {
          action: 'property.manager_unassigned',
          resourceType: 'PROPERTY',
          resourceId: id,
          resourceRef: property.reference_no,
          oldValue: { manager_user_id: managerUserId },
        });
        return this.loadProperty(tx, auth, id);
      }),
    );
  }

  // -- Units ------------------------------------------------------------------------------------

  @Get('properties/:id/units')
  async listPropertyUnits(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    const rows = await this.db.tx(auth, async (tx) => {
      await this.access.assertProperty(tx, auth, id);
      return tx.query<Unit>(`${UNIT_SELECT} AND u.property_id = $1 ORDER BY u.unit_number`, [id]);
    });
    return list(rows);
  }

  @Post('properties/:id/units')
  async createUnit(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const input = parse(CreateUnit, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const property = await this.loadProperty(tx, auth, id);
        if (property.status === 'ARCHIVED') throw AppError.conflict('PROPERTY_ARCHIVED', 'An archived property cannot take new units.');
        const unitId = uuidv7();
        await tx.exec(
          `INSERT INTO units (id, organization_id, property_id, unit_number, type, floor_level, bedrooms, bathrooms, carpet_area_sqft,
                              furnishing, expected_rent_amount, created_by, updated_by)
           VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
          [unitId, id, input.unit_number, input.type, input.floor_level ?? null, input.bedrooms ?? null, input.bathrooms ?? null,
           input.carpet_area_sqft ?? null, input.furnishing ?? null, input.expected_rent_amount ?? null, auth.userId],
        );
        await this.audit.record(tx, auth, {
          action: 'unit.created',
          resourceType: 'UNIT',
          resourceId: unitId,
          resourceRef: `${property.reference_no} / ${input.unit_number}`,
          newValue: input,
        });
        return this.loadUnit(tx, auth, unitId);
      }),
    );
  }

  @Get('units')
  async listUnits(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { occupancy_status, property_id } = parse(UnitQuery, query);
    const params: unknown[] = [];
    const where = [this.access.propertyFilter(auth, 'u.property_id', params)];
    if (occupancy_status) {
      params.push(occupancy_status);
      where.push(`u.occupancy_status = $${params.length}`);
    }
    if (property_id) {
      params.push(property_id);
      where.push(`u.property_id = $${params.length}`);
    }
    const rows = await this.db.tx(auth, (tx) => tx.query<Unit>(`${UNIT_SELECT} AND ${where.join(' AND ')} ORDER BY p.name, u.unit_number`, params));
    return list(rows);
  }

  @Get('units/:id')
  async getUnit(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.loadUnit(tx, auth, id)));
  }

  @Put('units/:id')
  async updateUnit(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateUnit, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const unit = await this.loadUnit(tx, auth, id);
        const before = await tx.one<any>('SELECT * FROM units WHERE id = $1 FOR UPDATE', [id]);
        assertVersion(before.version, ifMatchVersion(ifMatch));
        // Leases set RESERVED, OCCUPIED and NOTICE; those cannot be overridden by hand.
        if (input.occupancy_status && input.occupancy_status !== before.occupancy_status && !MANUAL_OCCUPANCY.includes(before.occupancy_status)) {
          throw AppError.invalidTransition('UNIT', before.occupancy_status, `mark it ${input.occupancy_status}`);
        }
        const params: unknown[] = [];
        const { sets, changed } = setClause(input, UNIT_COLUMNS, params);
        if (sets.length > 0) {
          params.push(auth.userId, id);
          await tx.exec(`UPDATE units SET ${sets.join(', ')}, updated_by = $${params.length - 1}, version = version + 1 WHERE id = $${params.length}`, params);
          await this.audit.record(tx, auth, {
            action: 'unit.updated',
            resourceType: 'UNIT',
            resourceId: id,
            resourceRef: `${unit.property_name} / ${before.unit_number}`,
            oldValue: pick(before, Object.keys(changed)),
            newValue: changed,
          });
        }
        return this.loadUnit(tx, auth, id);
      }),
    );
  }
}

@Module({ controllers: [PropertyController] })
export class PropertyModule {}
