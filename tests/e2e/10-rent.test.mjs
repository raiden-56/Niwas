// The rent loop: tenant onboarding, lease, invoices, online and offline payments, late fees, refunds.
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { api, idem, registerOrg, signIn, testPhone } from './lib.mjs';

const RENT = 2500000; // Rs 25,000
const LATE_FEE = 50000; // Rs 500

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
/** First day of the month `n` months after the current one. */
function month(n) {
  const [y, m] = today.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
const day = (monthStart, dd) => `${monthStart.slice(0, 8)}${String(dd).padStart(2, '0')}`;

/** The sandbox checkout is addressed through the web app; the tests call the same path on the API. */
const sandbox = (checkoutUrl, outcome) => api('POST', `${new URL(checkoutUrl).pathname}/${outcome}`);

describe('rent and payments', () => {
  let owner;
  let other;
  let tenant;
  let tenantId;
  let secondTenant;
  let unitId;
  let leaseId;

  const invoiceFor = async (periodStart) => {
    const all = (await api('GET', `/invoices?lease_id=${leaseId}`, { token: owner.token })).data;
    return all.find((i) => i.period_start === periodStart);
  };
  const cycle = async (asOf) => (await api('POST', '/admin/jobs/rent-cycle', { token: owner.token, body: { as_of: asOf } })).data;

  async function onboardTenant(name) {
    const phone = testPhone();
    const created = await api('POST', '/tenants', { token: owner.token, body: { full_name: name, phone } });
    assert.equal(created.status, 201);
    assert.equal(created.data.status, 'INVITED');
    const applied = await api('POST', `/tenants/${created.data.id}/submit-application`, { token: owner.token, body: { id_type: 'PAN', id_last4: '234f' } });
    assert.equal(applied.data.status, 'VERIFICATION');
    assert.equal(applied.data.id_last4, '234F');
    const approved = await api('POST', `/tenants/${created.data.id}/approve`, { token: owner.token, body: {} });
    assert.equal(approved.data.status, 'APPROVED');
    return { id: created.data.id, phone };
  }

  before(async () => {
    owner = await registerOrg('Rent test organization');
    other = await registerOrg('Unrelated organization');
    const property = await api('POST', '/properties', {
      token: owner.token,
      body: { name: 'Palm Grove', type: 'APARTMENT', address_line1: '4 Palm Street', city: 'Pune', state_code: 'MH', postal_code: '411001' },
    });
    await api('PUT', `/properties/${property.data.id}`, { token: owner.token, body: { status: 'ACTIVE' } });
    const unit = await api('POST', `/properties/${property.data.id}/units`, { token: owner.token, body: { unit_number: 'B-204', type: '2BHK', expected_rent_amount: RENT } });
    unitId = unit.data.id;
  });

  it('onboards a tenant and refuses a lease before approval', async () => {
    const phone = testPhone();
    const invited = await api('POST', '/tenants', { token: owner.token, body: { full_name: 'Unverified Person', phone } });
    const early = await api('POST', '/leases', {
      token: owner.token,
      body: { unit_id: unitId, tenant_id: invited.data.id, start_date: month(0), end_date: day(month(11), 28), rent_amount: RENT, rent_due_day: 5 },
    });
    assert.equal(early.status, 422);
    assert.equal(early.body.code, 'TENANT_NOT_APPROVED');

    const first = await onboardTenant('Asha Verma');
    tenantId = first.id;
    tenant = await signIn(first.phone);
    assert.equal(tenant.user.role, 'TENANT');
    assert.equal(tenant.user.tenant_id, tenantId);
    secondTenant = await onboardTenant('Rohan Iyer');
  });

  it('holds the unit for one lease at a time', async () => {
    const terms = { unit_id: unitId, start_date: month(0), end_date: day(month(11), 28), rent_amount: RENT, rent_due_day: 5, grace_days: 5, late_fee_type: 'FLAT', late_fee_value: LATE_FEE };
    const a = await api('POST', '/leases', { token: owner.token, body: { ...terms, tenant_id: tenantId } });
    const b = await api('POST', '/leases', { token: owner.token, body: { ...terms, tenant_id: secondTenant.id } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    leaseId = a.data.id;

    assert.equal((await api('POST', `/leases/${leaseId}/activate`, { token: owner.token })).body.code, 'LEASE_INVALID_TRANSITION');
    assert.equal((await api('POST', `/leases/${leaseId}/send-for-signature`, { token: owner.token })).data.status, 'PENDING_SIGNATURE');
    const blocked = await api('POST', `/leases/${b.data.id}/send-for-signature`, { token: owner.token });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'UNIT_NOT_AVAILABLE');
  });

  it('activates the lease, builds the schedule and bills what is due', async () => {
    assert.equal((await api('POST', `/leases/${leaseId}/sign`, { token: owner.token })).data.status, 'SIGNED');
    const active = await api('POST', `/leases/${leaseId}/activate`, { token: owner.token });
    assert.equal(active.data.status, 'ACTIVE');
    assert.equal(active.data.schedule.length, 12);
    assert.equal(active.data.schedule[0].rent_amount, RENT);
    assert.equal(active.data.schedule[0].due_date, day(month(0), 5));
    // The last month ends on the 28th, so it is charged in proportion.
    const last = active.data.schedule[11];
    const daysInLast = new Date(Date.UTC(Number(last.period_start.slice(0, 4)), Number(last.period_start.slice(5, 7)), 0)).getUTCDate();
    assert.equal(last.rent_amount, daysInLast === 28 ? RENT : Math.round((RENT * 28) / daysInLast));

    const unit = await api('GET', `/units/${unitId}`, { token: owner.token });
    assert.equal(unit.data.occupancy_status, 'OCCUPIED');
    const invoice = await invoiceFor(month(0));
    assert.ok(invoice, 'the current period is billed at activation');
    assert.equal(invoice.total_amount, RENT);
    assert.match(invoice.invoice_no, /^INV-\d{4}-\d{6}$/);
  });

  it('shows the tenant only their own lease and invoices', async () => {
    const dashboard = await api('GET', '/dashboards/tenant', { token: tenant.token });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.data.lease.id, leaseId);
    assert.ok(dashboard.data.outstanding_amount >= RENT);
    assert.deepEqual(dashboard.data.lease.allowed_actions, []);

    const stranger = await signIn(secondTenant.phone);
    const invoice = await invoiceFor(month(0));
    assert.equal((await api('GET', `/invoices/${invoice.id}`, { token: stranger.token })).status, 404);
    assert.deepEqual((await api('GET', '/invoices', { token: stranger.token })).data, []);
    assert.equal((await api('GET', `/leases/${leaseId}`, { token: stranger.token })).status, 404);
    assert.equal((await api('GET', '/tenants', { token: tenant.token })).status, 403);
    assert.equal((await api('GET', `/invoices/${invoice.id}`, { token: other.token })).status, 404);
    secondTenant.session = stranger;
  });

  it('checks the amount on the server and requires an idempotency key', async () => {
    const invoice = await invoiceFor(month(0));
    const noKey = await api('POST', '/payments/create', { token: tenant.token, body: { invoice_id: invoice.id, amount: RENT } });
    assert.equal(noKey.status, 422);
    assert.equal(noKey.body.code, 'IDEMPOTENCY_KEY_REQUIRED');
    for (const amount of [RENT - 100, RENT + 100, 1]) {
      const res = await api('POST', '/payments/create', { token: tenant.token, body: { invoice_id: invoice.id, amount }, headers: idem() });
      assert.equal(res.status, 422, `amount ${amount} must be refused`);
      assert.equal(res.body.code, 'AMOUNT_NOT_ALLOWED');
    }
    const notMine = await api('POST', '/payments/create', { token: secondTenant.session.token, body: { invoice_id: invoice.id, amount: RENT }, headers: idem() });
    assert.equal(notMine.status, 404);
    const staff = await api('POST', '/payments/create', { token: owner.token, body: { invoice_id: invoice.id, amount: RENT }, headers: idem() });
    assert.equal(staff.status, 403);
  });

  it('settles an invoice once, from a signed webhook, even when the webhook arrives twice', async () => {
    const invoice = await invoiceFor(month(0));
    const headers = idem();
    const created = await api('POST', '/payments/create', { token: tenant.token, body: { invoice_id: invoice.id, amount: RENT }, headers });
    assert.equal(created.status, 201);
    assert.equal(created.data.payment.status, 'PENDING');
    const replay = await api('POST', '/payments/create', { token: tenant.token, body: { invoice_id: invoice.id, amount: RENT }, headers });
    assert.equal(replay.data.payment.id, created.data.payment.id, 'a retried request must not create a second payment');

    // A forged webhook, and one with no signature, change nothing.
    const forged = { id: 'evt_forged', type: 'payment.captured', order_id: created.data.checkout.order_id, payment_id: 'x', amount: RENT, method: 'UPI' };
    assert.equal((await api('POST', '/payments/webhook', { body: forged, headers: { 'X-Webhook-Signature': 'a'.repeat(64) } })).status, 401);
    assert.equal((await api('POST', '/payments/webhook', { body: forged })).status, 401);
    assert.equal((await invoiceFor(month(0))).status, 'ISSUED');
    // Returning from checkout does not settle anything either: only the webhook does.
    assert.equal((await api('POST', '/payments/verify', { token: tenant.token, body: { payment_id: created.data.payment.id } })).data.status, 'PENDING');

    assert.equal((await sandbox(created.data.checkout.checkout_url, 'duplicate')).status, 200);
    const paid = await api('GET', `/invoices/${invoice.id}`, { token: tenant.token });
    assert.equal(paid.data.status, 'PAID');
    assert.equal(paid.data.amount_paid, RENT);
    assert.equal(paid.data.balance_amount, 0);
    assert.equal(paid.data.payments.filter((p) => p.status === 'CAPTURED').length, 1);

    const payment = await api('POST', '/payments/verify', { token: tenant.token, body: { payment_id: created.data.payment.id } });
    assert.equal(payment.data.status, 'CAPTURED');
    assert.match(payment.data.receipt_no, /^RCT-\d{4}-\d{6}$/);
    assert.equal(JSON.stringify(payment.data).toLowerCase().includes('card_number'), false);

    const receipt = await api('GET', `/payments/${payment.data.id}/receipt`, { token: tenant.token });
    assert.equal(receipt.data.amount, RENT);
    assert.equal(receipt.data.invoice_balance_amount, 0);
    assert.equal((await api('GET', `/payments/${payment.data.id}/receipt`, { token: secondTenant.session.token })).status, 404);
    assert.equal((await api('GET', `/payments/${payment.data.id}`, { token: other.token })).status, 404);

    const settlements = await api('GET', '/settlements', { token: owner.token });
    assert.equal(settlements.data.filter((s) => s.payment_id === payment.data.id).length, 1);
    const again = await api('POST', '/payments/create', { token: tenant.token, body: { invoice_id: invoice.id, amount: RENT }, headers: idem() });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'INVOICE_ALREADY_PAID');
  });

  it('refunds an online payment that lands after the invoice was settled offline', async () => {
    await cycle(month(1));
    const invoice = await invoiceFor(month(1));
    assert.ok(invoice, 'next month is billed by the rent job');
    const online = await api('POST', '/payments/create', { token: tenant.token, body: { invoice_id: invoice.id, amount: RENT }, headers: idem() });
    assert.equal(online.status, 201);

    const future = await api('POST', '/payments/offline', { token: owner.token, body: { invoice_id: invoice.id, amount: RENT, mode: 'CASH', paid_on: '2999-01-01' } });
    assert.equal(future.status, 422);
    const offline = await api('POST', '/payments/offline', { token: owner.token, body: { invoice_id: invoice.id, amount: RENT, mode: 'BANK_TRANSFER', reference: 'NEFT-TEST-1', paid_on: today } });
    assert.equal(offline.status, 201);
    assert.equal(offline.data.status, 'CAPTURED');
    assert.equal((await invoiceFor(month(1))).status, 'PAID');

    assert.equal((await sandbox(online.data.checkout.checkout_url, 'success')).status, 200);
    const duplicate = await api('GET', `/payments/${online.data.payment.id}`, { token: tenant.token });
    assert.equal(duplicate.data.is_duplicate, true);
    assert.equal(duplicate.data.status, 'REFUNDED');
    assert.equal(duplicate.data.refunded_amount, RENT);
    const after = await invoiceFor(month(1));
    assert.equal(after.amount_paid, RENT, 'the invoice is not credited twice');
    assert.equal((await api('GET', `/leases/${leaseId}`, { token: owner.token })).data.credit_balance_amount, 0);
  });

  it('marks an unpaid invoice overdue and charges the late fee exactly once', async () => {
    const asOf = day(month(2), 11); // due on the 5th, 5 days of grace
    const first = await cycle(asOf);
    assert.equal(first.marked_overdue, 1);
    assert.equal(first.late_fees_applied, 1);
    let invoice = await invoiceFor(month(2));
    assert.equal(invoice.status, 'OVERDUE');
    assert.equal(invoice.late_fee_amount, LATE_FEE);
    assert.equal(invoice.total_amount, RENT + LATE_FEE);

    const second = await cycle(asOf);
    assert.equal(second.invoices_issued, 0);
    assert.equal(second.marked_overdue, 0);
    assert.equal(second.late_fees_applied, 0);
    invoice = await invoiceFor(month(2));
    assert.equal(invoice.total_amount, RENT + LATE_FEE);
    const all = (await api('GET', `/invoices?lease_id=${leaseId}`, { token: owner.token })).data;
    assert.equal(new Set(all.map((i) => i.period_start)).size, all.length, 'no period is billed twice');
  });

  it('lets only an owner waive a late fee, with a reason, and never charges it again', async () => {
    const invoice = await invoiceFor(month(2));
    assert.equal((await api('POST', `/invoices/${invoice.id}/waive-late-fee`, { token: tenant.token, body: { reason: 'Please' } })).status, 403);
    assert.equal((await api('POST', `/invoices/${invoice.id}/waive-late-fee`, { token: owner.token, body: {} })).status, 422);
    const waived = await api('POST', `/invoices/${invoice.id}/waive-late-fee`, { token: owner.token, body: { reason: 'Bank holiday delayed the transfer' } });
    assert.equal(waived.status, 200);
    assert.equal(waived.data.late_fee_amount, 0);
    assert.equal(waived.data.total_amount, RENT);
    assert.ok(waived.data.lines.some((l) => l.line_type === 'WAIVER' && l.amount === -LATE_FEE));
    await cycle(day(month(2), 12));
    assert.equal((await invoiceFor(month(2))).total_amount, RENT);
  });

  it('keeps an overpayment as credit and applies it to the next invoice', async () => {
    const invoice = await invoiceFor(month(2));
    const part = await api('POST', '/payments/offline', { token: owner.token, body: { invoice_id: invoice.id, amount: 1000000, mode: 'CASH', paid_on: today } });
    assert.equal(part.status, 201);
    assert.equal((await invoiceFor(month(2))).status, 'OVERDUE', 'a part payment leaves an overdue invoice overdue');
    const rest = await api('POST', '/payments/offline', { token: owner.token, body: { invoice_id: invoice.id, amount: RENT - 1000000 + 100000, mode: 'CHEQUE', reference: 'CHQ 000123', paid_on: today } });
    assert.equal(rest.status, 201);
    assert.equal((await invoiceFor(month(2))).status, 'PAID');
    assert.equal((await api('GET', `/leases/${leaseId}`, { token: owner.token })).data.credit_balance_amount, 100000);

    await cycle(month(3));
    const next = await api('GET', `/invoices/${(await invoiceFor(month(3))).id}`, { token: owner.token });
    assert.equal(next.data.total_amount, RENT - 100000);
    assert.ok(next.data.lines.some((l) => l.line_type === 'CREDIT_APPLIED' && l.amount === -100000));
    assert.equal((await api('GET', `/leases/${leaseId}`, { token: owner.token })).data.credit_balance_amount, 0);
  });

  it('refunds within the paid amount and reopens the invoice', async () => {
    const invoice = await api('GET', `/invoices/${(await invoiceFor(month(0))).id}`, { token: owner.token });
    const payment = invoice.data.payments.find((p) => p.status === 'CAPTURED');
    assert.equal((await api('POST', `/payments/${payment.id}/refund`, { token: tenant.token, body: { amount: 100, reason: 'Mine' } })).status, 403);
    const tooMuch = await api('POST', `/payments/${payment.id}/refund`, { token: owner.token, body: { amount: RENT + 1, reason: 'Too much' } });
    assert.equal(tooMuch.status, 422);
    assert.equal(tooMuch.body.code, 'REFUND_EXCEEDS_PAYMENT');
    const refunded = await api('POST', `/payments/${payment.id}/refund`, { token: owner.token, body: { amount: 500000, reason: 'Agreed rebate for water outage' } });
    assert.equal(refunded.status, 200);
    assert.equal(refunded.data.status, 'PARTIALLY_REFUNDED');
    assert.equal(refunded.data.refunded_amount, 500000);
    const reopened = await invoiceFor(month(0));
    assert.equal(reopened.balance_amount, 500000);
    assert.ok(['PARTIALLY_PAID', 'OVERDUE'].includes(reopened.status));
  });

  it('refuses to void an invoice that has money against it', async () => {
    const paid = await invoiceFor(month(1));
    assert.equal((await api('POST', `/invoices/${paid.id}/void`, { token: owner.token, body: { reason: 'Mistake' } })).status, 409);
    const open = await invoiceFor(month(3));
    const voided = await api('POST', `/invoices/${open.id}/void`, { token: owner.token, body: { reason: 'Billed in error' } });
    assert.equal(voided.data.status, 'VOID');
    assert.equal((await api('GET', `/leases/${leaseId}`, { token: owner.token })).data.credit_balance_amount, 100000, 'applied credit returns to the lease');
  });

  it('summarises the portfolio for the owner and records everything in the audit trail', async () => {
    const dashboard = await api('GET', '/dashboards/owner', { token: owner.token });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.data.properties_count, 1);
    assert.equal(dashboard.data.occupied_units_count, 1);
    assert.equal(dashboard.data.collection_by_month.length, 6);
    assert.ok(dashboard.data.recent_payments.length >= 3);
    assert.equal((await api('GET', '/dashboards/owner', { token: tenant.token })).status, 403);

    const actions = (await api('GET', '/audit-logs', { token: owner.token })).data.map((row) => row.action);
    for (const action of ['lease.activated', 'payment.captured', 'payment.recorded_offline', 'payment.refunded', 'invoice.overdue', 'invoice.late_fee_waived', 'invoice.voided']) {
      assert.ok(actions.includes(action), `audit trail is missing ${action}`);
    }
    assert.equal((await api('GET', '/audit-logs/verify', { token: owner.token })).data.valid, true);
  });

  it('ends the lease and frees the unit', async () => {
    const ended = await api('POST', `/leases/${leaseId}/end`, { token: owner.token, body: { reason: 'Tenant moved out' } });
    assert.equal(ended.data.status, 'ENDED');
    assert.ok(ended.data.schedule.every((s) => s.status !== 'SCHEDULED'));
    assert.equal((await api('GET', `/units/${unitId}`, { token: owner.token })).data.occupancy_status, 'VACANT');
    assert.equal((await api('GET', `/tenants/${tenantId}`, { token: owner.token })).data.status, 'VACATED');
  });
});
