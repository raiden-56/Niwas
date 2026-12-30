import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { Expense } from '@pm/types';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { list, one } from '../../shared/http.js';
import { uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, assertVersion, ifMatchVersion, isOwner, nextReference } from '../../shared/kernel.js';
import { pick, setClause } from '../../shared/sql.js';
import { UuidPipe, parse, z, zDate, zMoney, zOptionalText, zText, zUuid } from '../../shared/validation.js';
import { FilesService } from '../files/files.module.js';
import { EXPENSE_CATEGORIES, ReasonBody } from './ops.common.js';

const ExpenseFields = {
  unit_id: zUuid.nullish(),
  category: z.enum(EXPENSE_CATEGORIES),
  vendor_id: zUuid.nullish(),
  description: zText(500, 2),
  expense_date: zDate,
  amount: zMoney,
  tax_amount: zMoney.optional(),
  paid_by: z.enum(['OWNER', 'MANAGER', 'ORGANIZATION']).nullish(),
  // How it was paid and a transaction reference. Never an account or card number.
  payment_mode: zOptionalText(40),
  payment_reference: zOptionalText(100),
  receipt_file_id: zUuid.nullish(),
};
const CreateBody = z.object({ property_id: zUuid, ...ExpenseFields });
const UpdateBody = z.object(ExpenseFields).partial();
const ListQuery = z.object({ property_id: zUuid.optional(), category: z.enum(EXPENSE_CATEGORIES).optional() });

const EXPENSE_COLUMNS = [
  'unit_id', 'category', 'vendor_id', 'description', 'expense_date', 'amount', 'tax_amount', 'total_amount', 'paid_by', 'payment_mode',
  'payment_reference', 'receipt_file_id',
];

const EXPENSE_SQL = `
  SELECT e.id, e.expense_no, e.property_id, p.name AS property_name, e.unit_id,
         CASE WHEN u.id IS NULL THEN NULL ELSE p.name || ' / ' || u.unit_number END AS unit_label,
         e.category, e.vendor_id, v.business_name AS vendor_name, e.work_order_id, e.description, e.expense_date, e.amount, e.tax_amount,
         e.total_amount, e.currency, e.status, e.paid_by, e.payment_mode, e.payment_reference, e.receipt_file_id, e.version, e.created_at
  FROM expenses e
  JOIN properties p ON p.id = e.property_id
  LEFT JOIN units u ON u.id = e.unit_id
  LEFT JOIN vendors v ON v.id = e.vendor_id`;

/**
 * Expenses of a property. Staff record them by hand; closing a maintenance request records one for
 * its work order. A manager sees and edits only expenses of assigned properties.
 */
@Controller('expenses')
@Roles('OWNER', 'ADMIN', 'PROPERTY_MANAGER')
export class ExpenseController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  private async load(tx: Tx, auth: AuthContext, id: string): Promise<Expense> {
    const params: unknown[] = [id];
    const row = await tx.one<Expense>(`${EXPENSE_SQL} WHERE e.id = $1 AND ${this.access.propertyFilter(auth, 'e.property_id', params)}`, params);
    if (!row) throw AppError.notFound('Expense');
    return row;
  }

  /** The unit must be in the property, the vendor in the organization, the receipt uploaded and clean. */
  private async checkReferences(tx: Tx, auth: AuthContext, propertyId: string, input: { unit_id?: string | null; vendor_id?: string | null; receipt_file_id?: string | null }) {
    const invalid = (field: string, message: string) => AppError.unprocessable('VALIDATION_FAILED', 'The request is not valid.', [{ field, code: 'NOT_FOUND', message }]);
    if (input.unit_id && !(await tx.one('SELECT 1 FROM units WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL', [input.unit_id, propertyId]))) {
      throw invalid('unit_id', 'This unit does not belong to the property.');
    }
    if (input.vendor_id && !(await tx.one('SELECT 1 FROM vendors WHERE id = $1 AND deleted_at IS NULL', [input.vendor_id]))) {
      throw invalid('vendor_id', 'Choose a vendor of this organization.');
    }
    if (input.receipt_file_id) await this.files.requireClean(tx, auth, input.receipt_file_id);
  }

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { property_id, category } = parse(ListQuery, query);
    const params: unknown[] = [];
    const where = [this.access.propertyFilter(auth, 'e.property_id', params)];
    if (property_id) {
      params.push(property_id);
      where.push(`e.property_id = $${params.length}`);
    }
    if (category) {
      params.push(category);
      where.push(`e.category = $${params.length}`);
    }
    const rows = await this.db.tx(auth, (tx) => tx.query<Expense>(`${EXPENSE_SQL} WHERE ${where.join(' AND ')} ORDER BY e.expense_date DESC, e.expense_no DESC LIMIT 500`, params));
    return list(rows);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const input = parse(CreateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.access.assertProperty(tx, auth, input.property_id);
        await this.checkReferences(tx, auth, input.property_id, input);
        const id = uuidv7();
        const expenseNo = await nextReference(tx, 'EXP');
        const tax = input.tax_amount ?? 0;
        await tx.exec(
          `INSERT INTO expenses (id, organization_id, expense_no, property_id, unit_id, category, vendor_id, description, expense_date, amount,
                                 tax_amount, total_amount, status, paid_by, payment_mode, payment_reference, receipt_file_id, approved_by,
                                 approved_at, created_by, updated_by)
           VALUES ($1, app_org(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'APPROVED', $12, $13, $14, $15, $16, now(), $16, $16)`,
          [
            id, expenseNo, input.property_id, input.unit_id ?? null, input.category, input.vendor_id ?? null, input.description, input.expense_date,
            input.amount, tax, input.amount + tax, input.paid_by ?? null, input.payment_mode, input.payment_reference, input.receipt_file_id ?? null,
            auth.userId,
          ],
        );
        await this.audit.record(tx, auth, {
          action: 'expense.created',
          resourceType: 'EXPENSE',
          resourceId: id,
          resourceRef: expenseNo,
          newValue: { status: 'APPROVED', property_id: input.property_id, category: input.category, expense_date: input.expense_date, total_amount: input.amount + tax },
        });
        return this.load(tx, auth, id);
      }),
    );
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, (tx) => this.load(tx, auth, id)));
  }

  /** An expense that came from a work order mirrors that job's cost: only an owner or administrator may change it. */
  @Put(':id')
  async update(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(UpdateBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.load(tx, auth, id);
        const before = await tx.one<any>('SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [id]);
        assertVersion(before.version, ifMatchVersion(ifMatch));
        if (before.work_order_id && !isOwner(auth)) throw AppError.forbidden('This expense was recorded from a work order. Only an owner can change it.');
        if (before.status === 'VOID') throw AppError.invalidTransition('EXPENSE', before.status, 'edit');
        await this.checkReferences(tx, auth, before.property_id, input);

        const changes: Record<string, unknown> = { ...input };
        if (input.amount !== undefined || input.tax_amount !== undefined) {
          changes.total_amount = (input.amount ?? before.amount) + (input.tax_amount ?? before.tax_amount);
        }
        const params: unknown[] = [];
        const { sets, changed } = setClause(changes, EXPENSE_COLUMNS, params);
        if (sets.length > 0) {
          params.push(auth.userId, id);
          await tx.exec(`UPDATE expenses SET ${sets.join(', ')}, updated_by = $${params.length - 1}, version = version + 1 WHERE id = $${params.length}`, params);
          await this.audit.record(tx, auth, {
            action: 'expense.updated',
            resourceType: 'EXPENSE',
            resourceId: id,
            resourceRef: before.expense_no,
            oldValue: pick(before, Object.keys(changed)),
            newValue: changed,
          });
        }
        return this.load(tx, auth, id);
      }),
    );
  }

  @Post(':id/void')
  @HttpCode(200)
  @Roles('OWNER', 'ADMIN')
  async void(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const { reason } = parse(ReasonBody, body);
    return one(
      await this.db.tx(auth, async (tx) => {
        await this.load(tx, auth, id);
        const before = await tx.one<any>('SELECT expense_no, status, version FROM expenses WHERE id = $1 FOR UPDATE', [id]);
        assertVersion(before.version, ifMatchVersion(ifMatch));
        if (before.status === 'VOID') throw AppError.invalidTransition('EXPENSE', before.status, 'void');
        await tx.exec(`UPDATE expenses SET status = 'VOID', updated_by = $2, version = version + 1 WHERE id = $1`, [id, auth.userId]);
        await this.audit.record(tx, auth, {
          action: 'expense.voided',
          resourceType: 'EXPENSE',
          resourceId: id,
          resourceRef: before.expense_no,
          oldValue: { status: before.status },
          newValue: { status: 'VOID' },
          reason,
        });
        return this.load(tx, auth, id);
      }),
    );
  }
}
