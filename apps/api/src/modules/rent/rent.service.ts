import { Injectable } from '@nestjs/common';
import type { Invoice, InvoiceLine, RentCycleResult } from '@pm/types';
import type { AuthContext } from '../../shared/auth.js';
import { addDays, daysBetween, formatDate, formatPeriod } from '../../shared/dates.js';
import { Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { sha256, uuidv7 } from '../../shared/ids.js';
import { Access, AuditService, Events, Notifier, nextReference, orgSettings, rupees, type Actor } from '../../shared/kernel.js';

/** Rent invoice state machine (specification section 21). */
export const PAYABLE_STATUSES = ['ISSUED', 'PARTIALLY_PAID', 'OVERDUE'];

/** Days relative to the due date on which the tenant is reminded. */
const REMINDER_OFFSETS = [-3, 0, 1, 3, 7];

export const INVOICE_SELECT = `
  SELECT i.id, i.invoice_no, i.type, i.status, i.lease_id, l.reference_no AS lease_reference_no, i.tenant_id,
         t.full_name AS tenant_name, i.unit_id, p.name || ' / ' || u.unit_number AS unit_label, u.property_id,
         p.name AS property_name, i.issue_date, i.due_date, i.period_start, i.period_end, i.subtotal_amount,
         i.late_fee_amount, i.tax_amount, i.total_amount, i.amount_paid, i.total_amount - i.amount_paid AS balance_amount,
         i.currency, i.paid_at, i.void_reason, l.partial_payment_allowed, l.min_partial_amount, i.version
  FROM invoices i
  JOIN leases l ON l.id = i.lease_id
  JOIN tenants t ON t.id = i.tenant_id
  JOIN units u ON u.id = i.unit_id
  JOIN properties p ON p.id = u.property_id
  WHERE TRUE`;

/** A stable UUID for a scheduled notification, so a job that runs twice notifies once. */
function stableId(...parts: (string | number)[]): string {
  const hex = sha256(parts.join(':'));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export interface AppliedPayment {
  applied: number;
  /** The part of the money that exceeded the balance and was kept as lease credit. */
  excess: number;
  status: string;
}

@Injectable()
export class RentService {
  constructor(
    private readonly access: Access,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
    private readonly events: Events,
  ) {}

  /** SQL condition restricting invoices (aliases i, u, t of INVOICE_SELECT) to what the caller may see. */
  scope(auth: AuthContext, params: unknown[]): string {
    if (auth.role === 'TENANT') {
      params.push(auth.userId);
      return `t.user_id = $${params.length}`;
    }
    return this.access.propertyFilter(auth, 'u.property_id', params);
  }

  async load(tx: Tx, auth: AuthContext, id: string): Promise<Invoice> {
    const params: unknown[] = [id];
    const row = await tx.one<Invoice>(`${INVOICE_SELECT} AND i.id = $1 AND ${this.scope(auth, params)}`, params);
    if (!row) throw AppError.notFound('Invoice');
    return row;
  }

  lines(tx: Tx, invoiceId: string): Promise<InvoiceLine[]> {
    return tx.query<InvoiceLine>('SELECT line_no, line_type, description, amount FROM invoice_lines WHERE invoice_id = $1 ORDER BY line_no', [invoiceId]);
  }

  private async addLine(tx: Tx, invoiceId: string, type: InvoiceLine['line_type'], description: string, amount: number): Promise<void> {
    await tx.exec(
      `INSERT INTO invoice_lines (id, organization_id, invoice_id, line_no, line_type, description, amount)
       VALUES ($1, app_org(), $2, (SELECT COALESCE(max(line_no), 0) + 1 FROM invoice_lines WHERE invoice_id = $2), $3, $4, $5)`,
      [uuidv7(), invoiceId, type, description, amount],
    );
  }

  // -- Issuing ----------------------------------------------------------------------------------

  /**
   * Turns schedule rows that have come due into invoices. Safe to run any number of times: a
   * schedule row is locked, and the unique index on invoices.rent_schedule_id forbids a second
   * invoice for the same period.
   */
  async issueDueInvoices(tx: Tx, asOf: string, leaseId?: string): Promise<number> {
    const settings = await orgSettings(tx);
    const due = await tx.query<any>(
      `SELECT rs.id, rs.lease_id, rs.period_start, rs.period_end, rs.due_date, rs.rent_amount, rs.other_charges_amount,
              l.primary_tenant_id, l.unit_id, l.currency, l.credit_balance_amount
       FROM rent_schedules rs JOIN leases l ON l.id = rs.lease_id
       WHERE rs.status = 'SCHEDULED' AND l.status IN ('ACTIVE','NOTICE_PERIOD')
         AND rs.due_date <= $1::date + $2::int AND ($3::uuid IS NULL OR l.id = $3)
       ORDER BY rs.due_date, rs.id
       FOR UPDATE OF rs`,
      [asOf, settings.invoice_lead_days, leaseId ?? null],
    );

    for (const row of due) {
      const lease = await tx.one<{ credit_balance_amount: number }>('SELECT credit_balance_amount FROM leases WHERE id = $1 FOR UPDATE', [row.lease_id]);
      const subtotal = row.rent_amount + row.other_charges_amount;
      // Money already held for the tenant from an earlier overpayment reduces this invoice.
      const credit = Math.min(lease!.credit_balance_amount, subtotal);
      const total = subtotal - credit;
      const id = uuidv7();
      const invoiceNo = await nextReference(tx, 'INV');
      const period = formatPeriod(row.period_start, row.period_end);

      await tx.exec(
        `INSERT INTO invoices (id, organization_id, invoice_no, lease_id, rent_schedule_id, tenant_id, unit_id, type, status,
                               issue_date, due_date, period_start, period_end, subtotal_amount, total_amount, currency, paid_at)
         VALUES ($1, app_org(), $2, $3, $4, $5, $6, 'RENT', $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, invoiceNo, row.lease_id, row.id, row.primary_tenant_id, row.unit_id, total === 0 ? 'PAID' : 'ISSUED', asOf, row.due_date,
         row.period_start, row.period_end, subtotal, total, row.currency, total === 0 ? new Date() : null],
      );
      await this.addLine(tx, id, 'RENT', `Rent for ${period}`, row.rent_amount);
      if (row.other_charges_amount > 0) await this.addLine(tx, id, 'MAINTENANCE_CHARGE', `Maintenance charge for ${period}`, row.other_charges_amount);
      if (credit > 0) {
        await this.addLine(tx, id, 'CREDIT_APPLIED', 'Credit from an earlier payment', -credit);
        await tx.exec('UPDATE leases SET credit_balance_amount = credit_balance_amount - $2, version = version + 1 WHERE id = $1', [row.lease_id, credit]);
      }
      await tx.exec(`UPDATE rent_schedules SET status = 'INVOICED', invoice_id = $2 WHERE id = $1`, [row.id, id]);
      await this.events.emit(tx, 'invoice.issued', 'INVOICE', id, { invoice_no: invoiceNo, total_amount: total, due_date: row.due_date });
      if (total > 0) {
        await this.notifier.notify(tx, {
          userIds: [await this.notifier.tenantUserId(tx, row.primary_tenant_id)],
          category: 'RENT',
          title: `Rent of ${rupees(total)} is due on ${formatDate(row.due_date)}`,
          body: `Invoice ${invoiceNo} for ${period}.`,
          entityType: 'INVOICE',
          entityId: id,
          eventId: stableId('invoice-issued', id),
        });
      }
    }
    return due.length;
  }

  // -- Overdue and late fees --------------------------------------------------------------------

  private lateFee(lease: { late_fee_type: string; late_fee_value: number; late_fee_cap_amount: number | null }, unpaid: number, daysLate: number): number {
    let fee = 0;
    if (lease.late_fee_type === 'FLAT') fee = lease.late_fee_value;
    if (lease.late_fee_type === 'PER_DAY') fee = lease.late_fee_value * Math.max(daysLate, 0);
    if (lease.late_fee_type === 'PERCENT') fee = Math.round((unpaid * lease.late_fee_value) / 10000);
    return lease.late_fee_cap_amount === null ? fee : Math.min(fee, lease.late_fee_cap_amount);
  }

  /**
   * Moves unpaid invoices past their grace period to OVERDUE and charges the late fee. A per-day
   * fee keeps growing with each run until it reaches its cap; a waived fee is never charged again.
   */
  async markOverdue(tx: Tx, asOf: string): Promise<{ marked: number; fees: number }> {
    const rows = await tx.query<any>(
      `SELECT i.id, i.invoice_no, i.status, i.due_date, i.total_amount, i.amount_paid, i.late_fee_amount, i.tenant_id, u.property_id,
              l.grace_days, l.late_fee_type, l.late_fee_value, l.late_fee_cap_amount,
              EXISTS (SELECT 1 FROM invoice_lines w WHERE w.invoice_id = i.id AND w.line_type = 'WAIVER') AS waived
       FROM invoices i JOIN leases l ON l.id = i.lease_id JOIN units u ON u.id = i.unit_id
       WHERE i.type = 'RENT' AND i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND i.due_date + l.grace_days < $1::date
       ORDER BY i.due_date, i.id
       FOR UPDATE OF i`,
      [asOf],
    );
    let marked = 0;
    let fees = 0;
    for (const row of rows) {
      const entering = row.status !== 'OVERDUE';
      const unpaidBeforeFee = row.total_amount - row.late_fee_amount - row.amount_paid;
      const fee = row.waived ? 0 : this.lateFee(row, Math.max(unpaidBeforeFee, 0), daysBetween(row.due_date, asOf));
      // A flat or percentage fee is set once, on entering OVERDUE. Only a per-day fee is recalculated later.
      const recalculate = !row.waived && (entering || row.late_fee_type === 'PER_DAY') && fee !== row.late_fee_amount && fee > row.late_fee_amount;
      if (!entering && !recalculate) continue;

      if (recalculate) {
        const existing = await tx.one('SELECT 1 FROM invoice_lines WHERE invoice_id = $1 AND line_type = \'LATE_FEE\'', [row.id]);
        if (existing) await tx.exec(`UPDATE invoice_lines SET amount = $2 WHERE invoice_id = $1 AND line_type = 'LATE_FEE'`, [row.id, fee]);
        else await this.addLine(tx, row.id, 'LATE_FEE', 'Late payment fee', fee);
        fees += 1;
      }
      const newFee = recalculate ? fee : row.late_fee_amount;
      await tx.exec(
        `UPDATE invoices SET status = 'OVERDUE', late_fee_amount = $2, total_amount = total_amount - late_fee_amount + $2, version = version + 1 WHERE id = $1`,
        [row.id, newFee],
      );
      if (entering) {
        marked += 1;
        await this.audit.record(tx, { system: true }, {
          action: 'invoice.overdue',
          resourceType: 'INVOICE',
          resourceId: row.id,
          resourceRef: row.invoice_no,
          oldValue: { status: row.status, late_fee_amount: row.late_fee_amount },
          newValue: { status: 'OVERDUE', late_fee_amount: newFee },
        });
        await this.notifier.notify(tx, {
          userIds: [await this.notifier.tenantUserId(tx, row.tenant_id)],
          category: 'RENT',
          title: `Rent invoice ${row.invoice_no} is overdue`,
          body: newFee > 0 ? `A late fee of ${rupees(newFee)} was added. Pay now to avoid further follow-up.` : 'Please pay as soon as you can.',
          entityType: 'INVOICE',
          entityId: row.id,
          priority: 'HIGH',
          eventId: stableId('invoice-overdue', row.id),
        });
      }
    }
    return { marked, fees };
  }

  /** Reminders 3 days before, on the day, and 1, 3 and 7 days after the due date. Managers join on day 3, owners on day 7. */
  async sendReminders(tx: Tx, asOf: string): Promise<number> {
    const rows = await tx.query<any>(
      `SELECT i.id, i.invoice_no, i.due_date, i.total_amount - i.amount_paid AS balance, i.tenant_id, t.full_name AS tenant_name,
              u.property_id, ($1::date - i.due_date) AS offset_days
       FROM invoices i JOIN units u ON u.id = i.unit_id JOIN tenants t ON t.id = i.tenant_id
       WHERE i.type = 'RENT' AND i.status IN ('ISSUED','PARTIALLY_PAID','OVERDUE') AND ($1::date - i.due_date) = ANY($2::int[])`,
      [asOf, REMINDER_OFFSETS],
    );
    for (const row of rows) {
      const offset: number = row.offset_days;
      const when = offset < 0 ? `is due in ${-offset} days` : offset === 0 ? 'is due today' : `was due ${offset} day${offset === 1 ? '' : 's'} ago`;
      await this.notifier.notify(tx, {
        userIds: [await this.notifier.tenantUserId(tx, row.tenant_id)],
        category: 'RENT',
        title: `Reminder: ${rupees(row.balance)} rent ${when}`,
        body: `Invoice ${row.invoice_no}, due ${formatDate(row.due_date)}.`,
        entityType: 'INVOICE',
        entityId: row.id,
        priority: offset > 0 ? 'HIGH' : 'NORMAL',
        eventId: stableId('reminder', row.id, offset),
      });
      if (offset === 3 || offset === 7) {
        const staff = offset === 3 ? await this.notifier.managerIds(tx, row.property_id) : await this.notifier.ownerIds(tx);
        await this.notifier.notify(tx, {
          userIds: staff,
          category: 'RENT',
          title: `${row.tenant_name} is ${offset} days late with rent`,
          body: `Invoice ${row.invoice_no}: ${rupees(row.balance)} outstanding.`,
          entityType: 'INVOICE',
          entityId: row.id,
          priority: 'HIGH',
          eventId: stableId('reminder-staff', row.id, offset),
        });
      }
    }
    return rows.length;
  }

  /** A lease past its end date becomes EXPIRED; the unit stays occupied until someone ends the lease. */
  async expireLeases(tx: Tx, asOf: string): Promise<number> {
    const rows = await tx.query<any>(
      `UPDATE leases l SET status = 'EXPIRED', version = l.version + 1
       FROM units u WHERE u.id = l.unit_id AND l.status = 'ACTIVE' AND l.end_date < $1::date
       RETURNING l.id, l.reference_no, u.property_id`,
      [asOf],
    );
    for (const row of rows) {
      await this.audit.record(tx, { system: true }, {
        action: 'lease.expired',
        resourceType: 'LEASE',
        resourceId: row.id,
        resourceRef: row.reference_no,
        oldValue: { status: 'ACTIVE' },
        newValue: { status: 'EXPIRED' },
      });
      await this.notifier.notify(tx, {
        userIds: await this.notifier.managerIds(tx, row.property_id),
        category: 'DOCUMENT',
        title: `Lease ${row.reference_no} has passed its end date`,
        body: 'Renew it with a new lease, or end it to release the unit.',
        entityType: 'LEASE',
        entityId: row.id,
        eventId: stableId('lease-expired', row.id),
      });
    }
    return rows.length;
  }

  /** The daily rent job for the organization of this transaction. Every step can be repeated safely. */
  async runCycle(tx: Tx, asOf: string): Promise<RentCycleResult> {
    const leasesExpired = await this.expireLeases(tx, asOf);
    const issued = await this.issueDueInvoices(tx, asOf);
    const overdue = await this.markOverdue(tx, asOf);
    const reminders = await this.sendReminders(tx, asOf);
    return { as_of: asOf, invoices_issued: issued, marked_overdue: overdue.marked, late_fees_applied: overdue.fees, reminders_sent: reminders, leases_expired: leasesExpired };
  }

  // -- Applying money ---------------------------------------------------------------------------

  /**
   * Applies received money to an invoice. The invoice row is locked first, so two payments landing
   * together are applied one after the other. Anything above the balance becomes credit on the lease.
   */
  async applyPayment(tx: Tx, invoiceId: string, amount: number, asOf: string): Promise<AppliedPayment> {
    const invoice = await tx.one<any>('SELECT id, lease_id, status, total_amount, amount_paid, due_date FROM invoices WHERE id = $1 FOR UPDATE', [invoiceId]);
    if (!invoice) throw AppError.notFound('Invoice');
    const balance = PAYABLE_STATUSES.includes(invoice.status) ? invoice.total_amount - invoice.amount_paid : 0;
    const applied = Math.min(amount, balance);
    const excess = amount - applied;
    let status: string = invoice.status;
    if (applied > 0) {
      const paid = invoice.amount_paid + applied;
      // A part payment on an overdue invoice leaves it overdue; only full payment clears it.
      status = paid === invoice.total_amount ? 'PAID' : invoice.status === 'OVERDUE' ? 'OVERDUE' : 'PARTIALLY_PAID';
      await tx.exec(
        `UPDATE invoices SET amount_paid = $2, status = $3, paid_at = CASE WHEN $3 = 'PAID' THEN now() ELSE NULL END, version = version + 1 WHERE id = $1`,
        [invoiceId, paid, status],
      );
    }
    if (excess > 0) {
      await tx.exec('UPDATE leases SET credit_balance_amount = credit_balance_amount + $2, version = version + 1 WHERE id = $1', [invoice.lease_id, excess]);
    }
    return { applied, excess, status };
  }

  /** Undoes applied money after a refund. A paid invoice goes back to ISSUED, or OVERDUE if its grace period has passed. */
  async reversePayment(tx: Tx, invoiceId: string, amount: number, asOf: string): Promise<void> {
    if (amount <= 0) return;
    const invoice = await tx.one<any>(
      `SELECT i.status, i.amount_paid, i.due_date, l.grace_days FROM invoices i JOIN leases l ON l.id = i.lease_id WHERE i.id = $1 FOR UPDATE OF i`,
      [invoiceId],
    );
    if (!invoice || !['PAID', 'PARTIALLY_PAID', 'OVERDUE'].includes(invoice.status)) return;
    const paid = Math.max(invoice.amount_paid - amount, 0);
    const late = addDays(invoice.due_date, invoice.grace_days) < asOf;
    const status = late ? 'OVERDUE' : paid > 0 ? 'PARTIALLY_PAID' : 'ISSUED';
    await tx.exec('UPDATE invoices SET amount_paid = $2, status = $3, paid_at = NULL, version = version + 1 WHERE id = $1', [invoiceId, paid, status]);
  }

  // -- Owner actions ----------------------------------------------------------------------------

  async waiveLateFee(tx: Tx, actor: Actor & AuthContext, id: string, reason: string, asOf: string): Promise<void> {
    const invoice = await tx.one<any>('SELECT invoice_no, status, late_fee_amount, total_amount, amount_paid, lease_id FROM invoices WHERE id = $1 FOR UPDATE', [id]);
    if (!invoice) throw AppError.notFound('Invoice');
    if (!PAYABLE_STATUSES.includes(invoice.status)) throw AppError.invalidTransition('INVOICE', invoice.status, 'waive the late fee');
    if (invoice.late_fee_amount <= 0) throw AppError.conflict('NO_LATE_FEE', 'This invoice has no late fee to waive.');

    const total = invoice.total_amount - invoice.late_fee_amount;
    const paid = Math.min(invoice.amount_paid, total);
    await this.addLine(tx, id, 'WAIVER', 'Late fee waived', -invoice.late_fee_amount);
    const settled = paid === total;
    await tx.exec(
      `UPDATE invoices SET late_fee_amount = 0, total_amount = $2, amount_paid = $3, status = $4,
              paid_at = CASE WHEN $5::boolean THEN now() ELSE paid_at END, version = version + 1 WHERE id = $1`,
      [id, total, paid, settled ? 'PAID' : invoice.status, settled],
    );
    // Money already paid towards the waived fee is returned to the tenant as lease credit.
    if (invoice.amount_paid > paid) {
      await tx.exec('UPDATE leases SET credit_balance_amount = credit_balance_amount + $2, version = version + 1 WHERE id = $1', [invoice.lease_id, invoice.amount_paid - paid]);
    }
    await this.audit.record(tx, actor, {
      action: 'invoice.late_fee_waived',
      resourceType: 'INVOICE',
      resourceId: id,
      resourceRef: invoice.invoice_no,
      oldValue: { late_fee_amount: invoice.late_fee_amount, total_amount: invoice.total_amount },
      newValue: { late_fee_amount: 0, total_amount: total },
      reason,
    });
  }

  async voidInvoice(tx: Tx, actor: Actor & AuthContext, id: string, reason: string): Promise<void> {
    const invoice = await tx.one<any>('SELECT invoice_no, status, amount_paid, lease_id, rent_schedule_id, tenant_id FROM invoices WHERE id = $1 FOR UPDATE', [id]);
    if (!invoice) throw AppError.notFound('Invoice');
    if (!['ISSUED', 'OVERDUE'].includes(invoice.status)) throw AppError.invalidTransition('INVOICE', invoice.status, 'void it');
    const pending = await tx.one(`SELECT 1 FROM payments WHERE invoice_id = $1 AND status IN ('CREATED','PENDING','AUTHORIZED') AND expires_at > now()`, [id]);
    if (invoice.amount_paid > 0 || pending) throw AppError.conflict('INVOICE_HAS_PAYMENTS', 'An invoice with payments, or a payment in progress, cannot be voided. Refund the payment first.');

    const credit = await tx.one<{ amount: number }>(`SELECT COALESCE(-sum(amount), 0)::bigint AS amount FROM invoice_lines WHERE invoice_id = $1 AND line_type = 'CREDIT_APPLIED'`, [id]);
    if (credit!.amount > 0) {
      await tx.exec('UPDATE leases SET credit_balance_amount = credit_balance_amount + $2, version = version + 1 WHERE id = $1', [invoice.lease_id, credit!.amount]);
    }
    await tx.exec(`UPDATE invoices SET status = 'VOID', void_reason = $2, version = version + 1 WHERE id = $1`, [id, reason]);
    if (invoice.rent_schedule_id) await tx.exec(`UPDATE rent_schedules SET status = 'SKIPPED' WHERE id = $1`, [invoice.rent_schedule_id]);
    await this.audit.record(tx, actor, {
      action: 'invoice.voided',
      resourceType: 'INVOICE',
      resourceId: id,
      resourceRef: invoice.invoice_no,
      oldValue: { status: invoice.status },
      newValue: { status: 'VOID' },
      reason,
    });
    await this.notifier.notify(tx, {
      userIds: [await this.notifier.tenantUserId(tx, invoice.tenant_id)],
      category: 'RENT',
      title: `Invoice ${invoice.invoice_no} was cancelled`,
      body: 'You do not need to pay it.',
      entityType: 'INVOICE',
      entityId: id,
    });
  }
}
