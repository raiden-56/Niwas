import { Body, Controller, Get, Headers, Param, Post, Put, Query } from '@nestjs/common';
import type { Vendor } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, Members, Notifier, assertVersion, ifMatchVersion } from '../../shared/kernel.js';
import { pick, setClause } from '../../shared/sql.js';
import { UuidPipe, parse, z, zOptionalText, zPhone, zText, zUuid } from '../../shared/validation.js';
import { CATEGORIES } from './ops.common.js';

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const VENDOR_STATUSES = ['INVITED', 'ACTIVE', 'SUSPENDED', 'BLOCKED'] as const;

const VendorFields = {
  business_name: zText(160, 2),
  contact_name: zText(120, 2),
  email: z.string().trim().toLowerCase().email().max(200).nullish().transform((v) => v ?? null),
  gstin: z.string().trim().toUpperCase().regex(GSTIN, 'Not a valid GSTIN').nullish().transform((v) => v ?? null),
  categories: z.array(z.enum(CATEGORIES)).min(1).max(CATEGORIES.length),
  service_areas: z.array(zText(80)).max(30).optional(),
};
const CreateBody = z.object({ ...VendorFields, phone: zPhone });
// The phone number is the vendor's sign-in and cannot be changed here.
const UpdateBody = z.object({ ...VendorFields, status: z.enum(['ACTIVE', 'SUSPENDED', 'BLOCKED']) }).partial();
const ListQuery = z.object({ category: z.enum(CATEGORIES).optional(), status: z.enum(VENDOR_STATUSES).optional() });
const RatingBody = z.object({ work_order_id: zUuid, rating: z.number().int().min(1).max(5), comment: zOptionalText(1000) });

const VENDOR_COLUMNS = ['business_name', 'contact_name', 'email', 'gstin', 'service_areas', 'status'];

const VENDOR_SQL = `
  SELECT v.id, v.business_name, v.contact_name, v.phone, v.email, v.gstin, v.status,
         COALESCE((SELECT array_agg(vs.category ORDER BY vs.category) FROM vendor_services vs WHERE vs.vendor_id = v.id), '{}') AS categories,
         COALESCE(v.service_areas, '{}') AS service_areas, v.rating_avg, v.rating_count, v.jobs_completed, v.version
  FROM vendors v
  WHERE v.deleted_at IS NULL`;

/** The organization's vendors. They are shared by all its properties, so every staff member sees them all. */
@Controller('vendors')
@Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
export class VendorController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly members: Members,
    private readonly notifier: Notifier,
  ) {}

  private async load(tx: Tx, id: string): Promise<Vendor> {
    const row = await tx.one<Vendor>(`${VENDOR_SQL} AND v.id = $1`, [id]);
    if (!row) throw AppError.notFound('Vendor');
    return row;
  }

  private async setCategories(tx: Tx, vendorId: string, categories: readonly string[]): Promise<void> {
    await tx.exec('DELETE FROM vendor_services WHERE vendor_id = $1', [vendorId]);
    for (const category of new Set(categories)) {
      await tx.exec('INSERT INTO vendor_services (id, organization_id, vendor_id, category) VALUES ($1, app_org(), $2, $3)', [uuidv7(), vendorId, category]);
    }
  }

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { category, status } = parse(ListQuery, query);
    const rows = await this.db.tx(auth, (tx) =>
      tx.query<Vendor>(
        `${VENDOR_SQL}
           AND ($1::text IS NULL OR v.status = $1)
           AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM vendor_services fs WHERE fs.vendor_id = v.id AND fs.category = $2))
         ORDER BY v.business_name, v.id`,
        [status ?? null, category ?? null],
      ),
    );
    return list(rows);
  }

  /** Creates the vendor, the services they offer, and the sign-in for their phone number. */
  @Post()
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(CreateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const duplicate = await tx.one('SELECT 1 FROM vendors WHERE phone = $1 AND deleted_at IS NULL', [input.phone]);
        if (duplicate) throw AppError.conflict('CONFLICT', 'A vendor with this phone number already exists.');
        const userId = await this.members.ensure(tx, { fullName: input.contact_name, phone: input.phone, role: 'VENDOR', invitedBy: auth.userId });

        const id = uuidv7();
        await tx.exec(
          `INSERT INTO vendors (id, organization_id, user_id, business_name, contact_name, phone, email, gstin, status, service_areas)
           VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, 'ACTIVE', $8)`,
          [id, userId, input.business_name, input.contact_name, input.phone, input.email, input.gstin, input.service_areas ?? []],
        );
        await this.setCategories(tx, id, input.categories);
        // Contact details stay out of the audit trail; the vendor row holds them.
        await this.audit.record(tx, auth, {
          action: 'vendor.created',
          resourceType: 'VENDOR',
          resourceId: id,
          resourceRef: input.business_name,
          newValue: { business_name: input.business_name, status: 'ACTIVE', categories: input.categories },
        });
        await this.notifier.notify(tx, {
          userIds: [userId],
          category: 'ACCOUNT',
          title: 'You were added as a vendor',
          body: 'You can now sign in with this phone number to receive quotation requests and work orders.',
        });
        return this.load(tx, id);
      }),
    );
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.load(tx, id)));
  }

  @Put(':id')
  async update(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const before = await tx.one<any>('SELECT * FROM vendors WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id]);
        if (!before) throw AppError.notFound('Vendor');
        assertVersion(before.version, ifMatchVersion(ifMatch));

        const params: unknown[] = [];
        const { sets, changed } = setClause(input, VENDOR_COLUMNS, params);
        if (sets.length > 0 || input.categories) {
          params.push(id);
          await tx.exec(`UPDATE vendors SET ${[...sets, 'version = version + 1'].join(', ')} WHERE id = $${params.length}`, params);
          if (input.categories) await this.setCategories(tx, id, input.categories);
          // Contact details are recorded as changed, not by value.
          const { contact_name: _name, email: _email, ...audited } = changed;
          await this.audit.record(tx, auth, {
            action: changed.status && changed.status !== before.status ? 'vendor.status_changed' : 'vendor.updated',
            resourceType: 'VENDOR',
            resourceId: id,
            resourceRef: before.business_name,
            oldValue: pick(before, Object.keys(audited)),
            newValue: {
              ...audited,
              ...(input.categories ? { categories: input.categories } : {}),
              ...('contact_name' in changed || 'email' in changed ? { contact_changed: true } : {}),
            },
          });
        }
        return this.load(tx, id);
      }),
    );
  }

  /**
   * Rates a vendor for a finished job: the work order must be theirs and VERIFIED or CLOSED, and
   * each person rates a work order once. The vendor's average is recomputed from all ratings.
   */
  @Post(':id/ratings')
  async rate(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    const input = parse(RatingBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        const vendor = await tx.one<{ business_name: string; rating_avg: number | null; rating_count: number }>(
          'SELECT business_name, rating_avg, rating_count FROM vendors WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
          [id],
        );
        if (!vendor) throw AppError.notFound('Vendor');

        const params: unknown[] = [input.work_order_id, id];
        const workOrder = await tx.one<{ status: string }>(
          `SELECT wo.status FROM work_orders wo JOIN maintenance_requests mr ON mr.id = wo.maintenance_request_id
           WHERE wo.id = $1 AND wo.vendor_id = $2 AND ${this.access.propertyFilter(auth, 'mr.property_id', params)}`,
          params,
        );
        if (!workOrder) {
          throw AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [
            { field: 'work_order_id', code: 'NOT_FOUND', message: 'Choose one of this vendor\'s work orders.' },
          ]);
        }
        if (workOrder.status !== 'VERIFIED' && workOrder.status !== 'CLOSED') throw AppError.invalidTransition('WORK_ORDER', workOrder.status, 'rate the vendor');
        const already = await tx.one('SELECT 1 FROM vendor_ratings WHERE work_order_id = $1 AND rated_by = $2', [input.work_order_id, auth.userId]);
        if (already) throw AppError.conflict('CONFLICT', 'You have already rated this work order.');

        await tx.exec(
          `INSERT INTO vendor_ratings (id, organization_id, vendor_id, work_order_id, rated_by, rating, comment)
           VALUES ($1, app_org(), $2, $3, $4, $5, $6)`,
          [uuidv7(), id, input.work_order_id, auth.userId, input.rating, input.comment],
        );
        const after = await tx.one<{ rating_avg: number; rating_count: number }>(
          `UPDATE vendors v SET rating_avg = r.average, rating_count = r.total, version = version + 1
           FROM (SELECT round(avg(rating), 2) AS average, count(*)::int AS total FROM vendor_ratings WHERE vendor_id = $1) r
           WHERE v.id = $1 RETURNING v.rating_avg, v.rating_count`,
          [id],
        );
        await this.audit.record(tx, auth, {
          action: 'vendor.rated',
          resourceType: 'VENDOR',
          resourceId: id,
          resourceRef: vendor.business_name,
          oldValue: { rating_avg: vendor.rating_avg, rating_count: vendor.rating_count },
          newValue: { rating: input.rating, work_order_id: input.work_order_id, rating_avg: after!.rating_avg, rating_count: after!.rating_count },
        });
        return this.load(tx, id);
      }),
    );
  }
}
