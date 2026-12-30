// Maintenance, vendors, sealed quotations, work orders, expenses and the vendor dashboard.
//
// Every describe block builds on one organization created in the first `before`. Each person signs
// in once and the session is reused: one-time codes are limited per address.
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { PNG, api, idem, registerOrg, signIn, testPhone, upload } from './lib.mjs';

const RUPEE = 100;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const validUntil = addDays(today, 21);
/** First day of the month `n` months after the current one. */
function month(n) {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

/** The response's data, after checking the status. The body is shown when the status is wrong. */
function ok(res, status = 200) {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.data;
}
/** Checks a refusal: the status and, when given, the problem code. */
function refused(res, status, code) {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  if (code) assert.equal(res.body.code, code);
}

const item = (item_type, description, rupees, tax_rate_bp) => ({ item_type, description, quantity: 1, unit: 'lot', unit_price_amount: rupees * RUPEE, tax_rate_bp });
/**
 * The three quotations for the leak. The server works the totals out from the lines:
 *   A  material 14,000 + labour 9,000 + tax 3,000 = Rs 26,000, 4 days, 180-day warranty
 *   B  material 10,500 + labour 7,500 + tax 1,500 = Rs 19,500, 6 days,  90-day warranty
 *   C  material 12,500 + labour 8,000 + tax 2,500 = Rs 23,000, 3 days, 365-day warranty
 */
const LEAK_QUOTES = {
  A: {
    items: [item('MATERIAL', 'Waterproofing membrane and sealant', 6000, 500), item('MATERIAL', 'CPVC pipes, joints and fittings', 6000, 1200), item('MATERIAL', 'Ceiling plaster, putty and paint', 2000, 1800), item('LABOUR', 'Trace the leak, re-lay the joint, re-plaster and paint', 9000, 1800)],
    estimated_days: 4,
    warranty_days: 180,
  },
  B: {
    items: [item('MATERIAL', 'Pipe joints, trap and sealant', 7500, 1800), item('MATERIAL', 'Plaster and putty', 3000, 500), item('LABOUR', 'Repair the leaking joint and patch the ceiling', 7500, 0)],
    estimated_days: 6,
    warranty_days: 90,
  },
  C: {
    items: [item('MATERIAL', 'Waterproofing membrane and coating', 8000, 500), item('MATERIAL', 'CPVC pipes and fittings', 2500, 1200), item('MATERIAL', 'Ceiling putty and paint', 2000, 1800), item('LABOUR', 'Replace the joint, waterproof the floor above, restore the ceiling', 8000, 1800)],
    estimated_days: 3,
    warranty_days: 365,
  },
};
const LEAK_TOTALS = {
  A: { material: 14000, labour: 9000, tax: 3000, total: 26000 },
  B: { material: 10500, labour: 7500, tax: 1500, total: 19500 },
  C: { material: 12500, labour: 8000, tax: 2500, total: 23000 },
};
/** A two-line quotation with no tax, for a given total in rupees. */
const smallQuote = (rupees, days = 2, warranty = 90) => ({
  items: [item('MATERIAL', 'Materials and fittings', rupees - 3000, 0), item('LABOUR', 'Labour', 3000, 0)],
  estimated_days: days,
  warranty_days: warranty,
});
const RECOMMENDATION = 'Vendor C costs Rs 3,500 more than the lowest quotation but finishes in 3 days and gives a one-year warranty.';

describe('operations', () => {
  let owner;
  let other;
  let manager;
  let outsider;
  let propertyId;
  let unitId;
  let secondPropertyId;
  /** A, B and C: { id, name, phone, token }. */
  const vendors = {};
  let suspendedVendorId;

  // Shared by the blocks below.
  let leak;
  const quotes = {};
  let leakOrder;
  let leakExpenseId;
  let tapRequest;
  let tapOrder;
  let burstRequest;
  let burstOrder;

  const photo = async (session) => (await upload(session.token, PNG)).id;
  const call = (session, method, path, body) => api(method, path, { token: session.token, body });
  const act = (session, id, verb, body = {}) => api('POST', `/maintenance/${id}/${verb}`, { token: session.token, body });
  const order = (session, id, verb, body = {}) => api('POST', `/work-orders/${id}/${verb}`, { token: session.token, body });
  const detail = async (session, id) => ok(await call(session, 'GET', `/maintenance/${id}`));

  async function raise(session, extra = {}) {
    return ok(
      await call(session, 'POST', '/maintenance', {
        property_id: propertyId,
        unit_id: unitId,
        category: 'PLUMBING',
        title: 'Kitchen tap is leaking',
        description: 'The kitchen tap drips all day and the cabinet below is damp.',
        ...extra,
      }),
      201,
    );
  }
  /** Raises a request and takes it to QUOTATION_REQUIRED with the given vendors invited. */
  async function requestQuotes(keys, extra = {}) {
    const request = await raise(manager, extra);
    ok(await act(manager, request.id, 'triage', { priority: 'P3', requires_quotation: true }));
    ok(await act(manager, request.id, 'assign', {}));
    ok(await act(manager, request.id, 'quotation-request', { vendor_ids: keys.map((key) => vendors[key].id), scope_note: 'Quote materials and labour separately.' }));
    return request;
  }
  async function invitationOf(key, requestId) {
    const rows = ok(await call(vendors[key], 'GET', '/quotation-requests'));
    const row = rows.find((entry) => entry.maintenance_request_id === requestId);
    assert.ok(row, `vendor ${key} has an invitation for the request`);
    return row;
  }
  /** The vendor writes a quotation for the request and submits it. */
  async function quote(key, requestId, body) {
    const invitation = await invitationOf(key, requestId);
    const draft = ok(await call(vendors[key], 'POST', '/quotations', { quotation_request_id: invitation.id, valid_until: validUntil, ...body }), 201);
    return ok(await call(vendors[key], 'POST', `/quotations/${draft.id}/submit`));
  }
  const workOrderOf = async (key, requestId) => ok(await call(vendors[key], 'GET', '/work-orders')).find((row) => row.maintenance_request_id === requestId);

  before(async () => {
    owner = await registerOrg('Operations test organization');
    other = await registerOrg('Unrelated organization');

    const address = { type: 'APARTMENT', address_line1: '14 Lake Road', city: 'Bengaluru', state_code: 'KA', postal_code: '560038' };
    const property = ok(await call(owner, 'POST', '/properties', { name: 'Lakeview Residency', ...address }), 201);
    propertyId = property.id;
    ok(await call(owner, 'PUT', `/properties/${propertyId}`, { status: 'ACTIVE' }));
    unitId = ok(await call(owner, 'POST', `/properties/${propertyId}/units`, { unit_number: 'A-302', type: '3BHK', expected_rent_amount: 25000 * RUPEE }), 201).id;
    secondPropertyId = ok(await call(owner, 'POST', '/properties', { name: 'Palm Court', ...address, address_line1: '22 Fifth Cross' }), 201).id;

    const managerPhone = testPhone();
    const outsiderPhone = testPhone();
    ok(await call(owner, 'POST', '/invitations', { full_name: 'Arjun Rao', phone: managerPhone, role: 'PROPERTY_MANAGER' }), 201);
    ok(await call(owner, 'POST', '/invitations', { full_name: 'Nisha Kapoor', phone: outsiderPhone, role: 'PROPERTY_MANAGER' }), 201);
    manager = await signIn(managerPhone);
    outsider = await signIn(outsiderPhone);
    ok(await call(owner, 'POST', `/properties/${propertyId}/assignments`, { manager_user_id: manager.user.id, role: 'PRIMARY' }), 201);

    for (const [key, name] of Object.entries({ A: 'Apex Plumbing Co.', B: 'Bluewater Plumbers', C: 'ClearFlow Waterproofing' })) {
      const phone = testPhone();
      const created = ok(
        await call(manager, 'POST', '/vendors', { business_name: name, contact_name: `Contact ${key}`, phone, categories: ['PLUMBING', 'WATER_LEAKAGE', 'CIVIL'], service_areas: ['Bengaluru'] }),
        201,
      );
      const session = await signIn(phone);
      assert.equal(session.user.role, 'VENDOR');
      vendors[key] = { id: created.id, name, phone, token: session.token, user: session.user };
    }
  });

  // -----------------------------------------------------------------------------------------------
  describe('vendors', () => {
    it('creates vendors with a sign-in, and lists them by category and status', async () => {
      const one = ok(await call(manager, 'GET', `/vendors/${vendors.A.id}`));
      assert.equal(one.business_name, 'Apex Plumbing Co.');
      assert.equal(one.status, 'ACTIVE');
      assert.deepEqual(one.categories, ['CIVIL', 'PLUMBING', 'WATER_LEAKAGE']);
      assert.deepEqual(one.service_areas, ['Bengaluru']);
      assert.equal(one.jobs_completed, 0);
      assert.equal(one.rating_avg, null);

      assert.equal(ok(await call(owner, 'GET', '/vendors?category=PLUMBING')).length, 3);
      assert.equal(ok(await call(owner, 'GET', '/vendors?category=AC')).length, 0);
      assert.equal(ok(await call(owner, 'GET', '/vendors?status=SUSPENDED')).length, 0);
      refused(await call(owner, 'GET', '/vendors?category=GARDENING'), 422, 'VALIDATION_FAILED');
    });

    it('refuses a second vendor on the same phone, a staff phone, and invalid details', async () => {
      const body = { business_name: 'Copycat Repairs', contact_name: 'Someone Else', categories: ['PLUMBING'] };
      refused(await call(manager, 'POST', '/vendors', { ...body, phone: vendors.A.phone }), 409);
      refused(await call(manager, 'POST', '/vendors', { ...body, phone: manager.phone }), 409, 'USER_HAS_OTHER_ROLE');
      const invalid = await call(manager, 'POST', '/vendors', { ...body, phone: testPhone(), gstin: 'NOT-A-GSTIN', categories: [] });
      refused(invalid, 422, 'VALIDATION_FAILED');
      assert.deepEqual(invalid.body.errors.map((e) => e.field).sort(), ['categories', 'gstin']);
    });

    it('lets staff change a vendor, with an optional version check', async () => {
      const created = ok(await call(owner, 'POST', '/vendors', { business_name: 'Delta Electricals', contact_name: 'Contact D', phone: testPhone(), categories: ['ELECTRICAL'] }), 201);
      suspendedVendorId = created.id;
      refused(await api('PUT', `/vendors/${created.id}`, { token: owner.token, body: { status: 'SUSPENDED' }, headers: { 'If-Match': '"99"' } }), 412, 'VERSION_CONFLICT');
      const changed = ok(await api('PUT', `/vendors/${created.id}`, { token: owner.token, body: { status: 'SUSPENDED', categories: ['ELECTRICAL', 'AC'] }, headers: { 'If-Match': `"${created.version}"` } }));
      assert.equal(changed.status, 'SUSPENDED');
      assert.deepEqual(changed.categories, ['AC', 'ELECTRICAL']);
      assert.equal(changed.version, created.version + 1);
      assert.equal(ok(await call(owner, 'GET', '/vendors?status=SUSPENDED')).length, 1);
    });

    it('keeps the vendor list away from vendors and from other organizations', async () => {
      refused(await call(vendors.A, 'GET', '/vendors'), 403, 'FORBIDDEN');
      refused(await call(vendors.A, 'GET', `/vendors/${vendors.B.id}`), 403, 'FORBIDDEN');
      refused(await call(other, 'GET', `/vendors/${vendors.A.id}`), 404, 'NOT_FOUND');
      assert.deepEqual(ok(await call(other, 'GET', '/vendors')), []);
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('a request through three quotations to a closed job', () => {
    const invitations = {};

    it('is raised by a manager with a photo', async () => {
      const reported = await photo(manager);
      const body = {
        property_id: propertyId,
        unit_id: unitId,
        category: 'WATER_LEAKAGE',
        title: 'Bathroom ceiling is leaking',
        description: 'Water has been dripping from the ceiling of the master bathroom for two days.',
        location_note: 'Master bathroom, above the shower',
        attachment_file_ids: [reported],
      };
      const key = idem();
      const created = await api('POST', '/maintenance', { token: manager.token, body, headers: key });
      leak = ok(created, 201);
      assert.match(leak.reference_no, /^MR-\d{4}-\d{6}$/);
      assert.equal(leak.status, 'CREATED');
      assert.equal(leak.source, 'MANAGER');
      assert.equal(leak.property_id, propertyId);
      assert.equal(leak.unit_id, unitId);
      assert.equal(leak.unit_label, 'Lakeview Residency / A-302');
      assert.equal(leak.tenant_id, null);
      assert.equal(leak.priority, null);
      assert.equal(leak.attachments.length, 1);
      assert.equal(leak.attachments[0].stage, 'REPORTED');
      assert.deepEqual(leak.history.map((h) => [h.from_status, h.to_status]), [[null, 'CREATED']]);
      for (const action of ['edit', 'triage', 'cancel', 'comment', 'attach']) assert.ok(leak.allowed_actions.includes(action), `allowed: ${action}`);
      assert.equal(leak.allowed_actions.includes('approve'), false);

      // The same key again returns the same request, not a second one.
      const again = await api('POST', '/maintenance', { token: manager.token, body, headers: key });
      assert.equal(again.data.id, leak.id);
      assert.equal(ok(await call(manager, 'GET', '/maintenance')).filter((row) => row.title === body.title).length, 1);
    });

    it('validates what staff send', async () => {
      const body = { category: 'PLUMBING', title: 'Tap', description: 'The tap leaks.' };
      refused(await call(manager, 'POST', '/maintenance', body), 422, 'VALIDATION_FAILED');
      refused(await call(manager, 'POST', '/maintenance', { ...body, property_id: propertyId, category: 'GARDENING' }), 422, 'VALIDATION_FAILED');
      // A unit of another property, and a property the manager is not assigned to.
      const strayUnit = ok(await call(owner, 'POST', `/properties/${secondPropertyId}/units`, { unit_number: 'B-101', type: '2BHK' }), 201);
      refused(await call(manager, 'POST', '/maintenance', { ...body, property_id: propertyId, unit_id: strayUnit.id }), 422, 'VALIDATION_FAILED');
      refused(await call(manager, 'POST', '/maintenance', { ...body, property_id: secondPropertyId }), 404, 'NOT_FOUND');
      // A file that was never uploaded cannot be attached.
      const target = ok(await call(manager, 'POST', '/files/upload-url', { original_name: 'x.png', mime_type: 'image/png', size_bytes: PNG.length, purpose: 'MAINTENANCE' }));
      refused(await call(manager, 'POST', '/maintenance', { ...body, property_id: propertyId, attachment_file_ids: [target.file_id] }), 422, 'FILE_NOT_CLEAN');
    });

    it('is edited while new, triaged, and assigned to the manager', async () => {
      const edited = ok(await call(manager, 'PUT', `/maintenance/${leak.id}`, { location_note: 'Master bathroom ceiling' }));
      assert.equal(edited.location_note, 'Master bathroom ceiling');
      assert.equal(edited.title, 'Bathroom ceiling is leaking');

      refused(await act(manager, leak.id, 'assign', {}), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await api('POST', `/maintenance/${leak.id}/triage`, { token: manager.token, body: { priority: 'P2' }, headers: { 'If-Match': '"99"' } }), 412, 'VERSION_CONFLICT');
      const triaged = ok(await act(manager, leak.id, 'triage', { priority: 'P2', requires_quotation: true, estimated_cost_amount: 25000 * RUPEE }));
      assert.equal(triaged.status, 'TRIAGED');
      assert.equal(triaged.priority, 'P2');
      assert.equal(triaged.estimated_cost_amount, 25000 * RUPEE);
      const dueInHours = (Date.parse(triaged.sla_resolve_due_at) - Date.now()) / 3_600_000;
      assert.ok(dueInHours > 71 && dueInHours <= 72, `P2 is due in 72 hours, got ${dueInHours}`);
      refused(await act(manager, leak.id, 'triage', { priority: 'P1' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await call(manager, 'PUT', `/maintenance/${leak.id}`, { title: 'Too late to edit' }), 409, 'MAINTENANCE_INVALID_TRANSITION');

      const assigned = ok(await act(manager, leak.id, 'assign', {}));
      assert.equal(assigned.status, 'ASSIGNED');
      assert.equal(assigned.assigned_manager_user_id, manager.user.id);
      assert.equal(assigned.work_order, null);
    });

    it('needs at least two active vendors to be invited', async () => {
      refused(await act(manager, leak.id, 'quotation-request', { vendor_ids: [vendors.A.id] }), 422, 'QUOTATION_MIN_VENDORS');
      refused(await act(manager, leak.id, 'quotation-request', { vendor_ids: [vendors.A.id, suspendedVendorId] }), 422, 'VENDOR_NOT_ACTIVE');
      const sent = ok(
        await act(manager, leak.id, 'quotation-request', {
          vendor_ids: [vendors.A.id, vendors.B.id, vendors.C.id],
          scope_note: 'Find the source in the bathroom above, repair it, and restore the ceiling.',
          respond_by: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        }),
      );
      assert.equal(sent.status, 'QUOTATION_REQUIRED');
      assert.equal(sent.quotation_requests.length, 3);
      assert.ok(sent.quotation_requests.every((row) => row.status === 'SENT'));
    });

    it('shows each vendor their own invitation and nothing of the others', async () => {
      for (const key of ['A', 'B', 'C']) {
        const rows = ok(await call(vendors[key], 'GET', '/quotation-requests'));
        assert.equal(rows.length, 1);
        assert.equal(rows[0].maintenance_request_id, leak.id);
        assert.equal(rows[0].status, 'SENT');
        assert.equal(rows[0].quotation, null);
        invitations[key] = rows[0].id;
        const opened = ok(await call(vendors[key], 'GET', `/quotation-requests/${rows[0].id}`));
        assert.equal(opened.status, 'VIEWED');
        assert.equal(opened.title, 'Bathroom ceiling is leaking');
        assert.equal(opened.attachments.length, 1, 'the vendor sees the photo of the problem');
      }
      refused(await call(vendors.A, 'GET', `/quotation-requests/${invitations.B}`), 404, 'NOT_FOUND');
      refused(await call(vendors.A, 'POST', `/quotation-requests/${invitations.B}/decline`, { reason: 'Not mine to decline' }), 404, 'NOT_FOUND');
      refused(await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitations.B, valid_until: validUntil, ...LEAK_QUOTES.A }), 404, 'NOT_FOUND');
      refused(await call(owner, 'GET', '/quotation-requests'), 403, 'FORBIDDEN');

      const comparison = await call(vendors.A, 'GET', `/maintenance/${leak.id}/quotations`);
      assert.ok([403, 404].includes(comparison.status), 'a vendor never reaches the comparison');
      refused(await call(vendors.A, 'GET', '/maintenance'), 403, 'FORBIDDEN');

      const seen = await detail(vendors.A, leak.id);
      assert.equal(seen.estimated_cost_amount, null, 'the estimate is not shown to a vendor');
      assert.deepEqual(seen.quotation_requests, [], 'a vendor does not learn who else was invited');
      assert.equal(seen.work_order, null);
      for (const action of ['triage', 'assign', 'approve', 'request_quotations', 'close']) assert.equal(seen.allowed_actions.includes(action), false);
      for (const key of ['B', 'C']) assert.equal(JSON.stringify(seen).includes(vendors[key].name), false);
    });

    it('computes every amount from the lines and keeps a draft private', async () => {
      const draft = ok(
        await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitations.A, valid_until: validUntil, total_amount: 1, tax_amount: 1, ...LEAK_QUOTES.A }),
        201,
      );
      quotes.A = draft.id;
      assert.equal(draft.status, 'DRAFT');
      assert.match(draft.quotation_no, /^QT-\d{4}-\d{6}$/);
      assert.equal(draft.revision, 1);
      assert.equal(draft.material_amount, LEAK_TOTALS.A.material * RUPEE);
      assert.equal(draft.labour_amount, LEAK_TOTALS.A.labour * RUPEE);
      assert.equal(draft.tax_amount, LEAK_TOTALS.A.tax * RUPEE);
      assert.equal(draft.total_amount, LEAK_TOTALS.A.total * RUPEE);
      assert.equal(draft.items.length, 4);
      assert.equal(draft.items[0].line_total_amount, 6000 * RUPEE);
      assert.equal(draft.submitted_at, null);

      // Staff do not see a draft, and it does not count as received.
      refused(await call(owner, 'GET', `/quotations/${draft.id}`), 404, 'NOT_FOUND');
      const empty = ok(await call(manager, 'GET', `/maintenance/${leak.id}/quotations`));
      assert.equal(empty.received, 0);
      assert.deepEqual(empty.quotations, []);
      assert.equal((await detail(manager, leak.id)).status, 'QUOTATION_REQUIRED');

      refused(await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitations.A, valid_until: validUntil, ...LEAK_QUOTES.A }), 409, 'QUOTATION_ALREADY_EXISTS');
      const invalid = await call(vendors.A, 'PUT', `/quotations/${draft.id}`, { discount_amount: 99_000_000 });
      refused(invalid, 422, 'VALIDATION_FAILED');
      const noted = ok(await call(vendors.A, 'PUT', `/quotations/${draft.id}`, { notes: 'Work between 10 am and 6 pm.' }));
      assert.equal(noted.notes, 'Work between 10 am and 6 pm.');
      assert.equal(noted.total_amount, LEAK_TOTALS.A.total * RUPEE);
    });

    it('moves the request on when the first quotation is submitted', async () => {
      const submitted = ok(await call(vendors.A, 'POST', `/quotations/${quotes.A}/submit`));
      assert.equal(submitted.status, 'SUBMITTED');
      assert.ok(submitted.submitted_at);
      refused(await call(vendors.A, 'POST', `/quotations/${quotes.A}/submit`), 409, 'QUOTATION_INVALID_TRANSITION');
      refused(await call(vendors.A, 'PUT', `/quotations/${quotes.A}`, { notes: 'Changed after sending' }), 409, 'QUOTATION_INVALID_TRANSITION');
      assert.equal((await detail(manager, leak.id)).status, 'QUOTATION_RECEIVED');
      assert.equal((await invitationOf('A', leak.id)).status, 'QUOTED');

      // One quotation is not enough to ask for approval.
      refused(await act(manager, leak.id, 'submit-for-approval', { recommended_quotation_id: quotes.A }), 422, 'QUOTATION_MIN_NOT_MET');

      for (const key of ['B', 'C']) {
        const sent = await quote(key, leak.id, LEAK_QUOTES[key]);
        quotes[key] = sent.id;
        assert.equal(sent.material_amount, LEAK_TOTALS[key].material * RUPEE);
        assert.equal(sent.labour_amount, LEAK_TOTALS[key].labour * RUPEE);
        assert.equal(sent.tax_amount, LEAK_TOTALS[key].tax * RUPEE);
        assert.equal(sent.total_amount, LEAK_TOTALS[key].total * RUPEE);
      }
    });

    it('never lets a vendor read or change another vendor\'s quotation', async () => {
      for (const [reader, target] of [['B', 'A'], ['A', 'C'], ['C', 'B']]) {
        refused(await call(vendors[reader], 'GET', `/quotations/${quotes[target]}`), 404, 'NOT_FOUND');
        refused(await call(vendors[reader], 'PUT', `/quotations/${quotes[target]}`, { notes: 'Peeking' }), 404, 'NOT_FOUND');
        refused(await call(vendors[reader], 'POST', `/quotations/${quotes[target]}/submit`), 404, 'NOT_FOUND');
        refused(await call(vendors[reader], 'POST', `/quotations/${quotes[target]}/revise`), 404, 'NOT_FOUND');
        refused(await call(vendors[reader], 'POST', `/quotations/${quotes[target]}/withdraw`, { reason: 'Sabotage attempt' }), 404, 'NOT_FOUND');
      }
      const own = ok(await call(vendors.B, 'GET', `/quotations/${quotes.B}`));
      assert.equal(own.vendor_id, vendors.B.id);
      // Nothing a vendor can read about the request mentions the others or their prices.
      const seen = JSON.stringify([await detail(vendors.B, leak.id), ok(await call(vendors.B, 'GET', '/quotation-requests')), ok(await call(vendors.B, 'GET', '/dashboards/vendor'))]);
      for (const key of ['A', 'C']) {
        assert.equal(seen.includes(vendors[key].name), false, `vendor B sees nothing of vendor ${key}`);
        assert.equal(seen.includes(String(LEAK_TOTALS[key].total * RUPEE)), false);
        assert.equal(seen.includes(quotes[key]), false);
      }
    });

    it('keeps comments between vendors apart', async () => {
      const question = ok(await call(vendors.A, 'POST', `/maintenance/${leak.id}/comments`, { body: 'Is the flat above open on Sunday?', visibility: 'VENDOR_THREAD' }), 201);
      assert.equal(question.author_role, 'VENDOR');
      refused(await call(vendors.A, 'POST', `/maintenance/${leak.id}/comments`, { body: 'To the tenant directly', visibility: 'TENANT_THREAD' }), 403, 'FORBIDDEN');
      refused(await call(vendors.A, 'POST', `/maintenance/${leak.id}/comments`, { body: 'Into the staff notes', visibility: 'INTERNAL' }), 403, 'FORBIDDEN');
      ok(await call(manager, 'POST', `/maintenance/${leak.id}/comments`, { body: 'Vendor B was slow on the last job.', visibility: 'INTERNAL' }), 201);
      ok(await call(manager, 'POST', `/maintenance/${leak.id}/comments`, { body: 'The flat above is open on weekdays.', visibility: 'VENDOR_THREAD' }), 201);

      const bodies = async (session) => ok(await call(session, 'GET', `/maintenance/${leak.id}/comments`)).map((c) => c.body);
      assert.deepEqual(await bodies(vendors.B), ['The flat above is open on weekdays.']);
      assert.deepEqual(await bodies(vendors.A), ['Is the flat above open on Sunday?', 'The flat above is open on weekdays.']);
      assert.equal((await bodies(manager)).length, 3);
      assert.deepEqual((await detail(vendors.B, leak.id)).comments.map((c) => c.body), ['The flat above is open on weekdays.']);
    });

    it('compares the quotations as facts and selects nothing', async () => {
      const comparison = ok(await call(manager, 'GET', `/maintenance/${leak.id}/quotations`));
      assert.equal(comparison.quotations.length, 3);
      assert.deepEqual(comparison.quotations.map((q) => q.total_amount), [26000, 19500, 23000].map((r) => r * RUPEE), 'in the order they arrived, not by price');
      assert.equal(comparison.lowest_total_id, quotes.B);
      assert.equal(comparison.fastest_id, quotes.C);
      assert.equal(comparison.longest_warranty_id, quotes.C);
      assert.equal(comparison.recommended_id, null);
      assert.equal(comparison.approved_id, null);
      assert.equal(comparison.min_required, 2);
      assert.equal(comparison.received, 3);
      assert.equal(comparison.requested, 3);
      assert.equal(comparison.manager_approval_limit_amount, 10000 * RUPEE);
      assert.ok(comparison.quotations.every((q) => q.status === 'SUBMITTED'));

      const request = await detail(manager, leak.id);
      assert.equal(request.status, 'QUOTATION_RECEIVED');
      assert.equal(request.approved_quotation_id, null);
      assert.equal(request.approved_cost_amount, null);
      assert.equal(request.assigned_vendor_id, null);
      assert.equal(request.work_order, null);
      assert.ok(request.allowed_actions.includes('submit_for_approval'));
      assert.equal(request.allowed_actions.includes('approve'), false, 'every quotation is above the manager\'s limit');
    });

    it('stops a manager above the approval limit and asks for a reason when the lowest is passed over', async () => {
      // All three are above Rs 10,000, so none can be approved by the manager, not even the lowest.
      for (const key of ['A', 'B', 'C']) {
        refused(await act(manager, leak.id, 'approve', { quotation_id: quotes[key], reason: 'Good vendor' }), 403, 'APPROVAL_LIMIT_EXCEEDED');
      }
      refused(await act(manager, leak.id, 'approve', {}), 422, 'VALIDATION_FAILED');
      refused(await act(manager, leak.id, 'submit-for-approval', {}), 422, 'VALIDATION_FAILED');
      refused(await act(manager, leak.id, 'submit-for-approval', { recommended_quotation_id: quotes.C }), 422, 'JUSTIFICATION_REQUIRED');
      refused(await act(manager, leak.id, 'submit-for-approval', { recommended_quotation_id: quotes.A, note: '  ' }), 422);
      refused(await act(manager, leak.id, 'submit-for-approval', { recommended_quotation_id: leak.id, note: 'Not a quotation' }), 422, 'VALIDATION_FAILED');
      assert.equal((await detail(manager, leak.id)).status, 'QUOTATION_RECEIVED');

      const sent = ok(await act(manager, leak.id, 'submit-for-approval', { recommended_quotation_id: quotes.C, note: RECOMMENDATION }));
      assert.equal(sent.status, 'OWNER_APPROVAL');
      assert.equal(sent.approved_quotation_id, null);
      assert.equal(sent.work_order, null);
      assert.equal(sent.allowed_actions.includes('approve'), false, 'the decision is now the owner\'s');
    });

    it('approves nothing until the owner decides', async () => {
      const comparison = ok(await call(owner, 'GET', `/maintenance/${leak.id}/quotations`));
      assert.equal(comparison.recommended_id, quotes.C);
      assert.equal(comparison.approved_id, null);
      assert.equal(comparison.lowest_total_id, quotes.B, 'the markers do not move with the recommendation');
      const recommended = comparison.quotations.find((q) => q.id === quotes.C);
      assert.equal(recommended.status, 'RECOMMENDED');
      assert.equal(recommended.recommendation_note, RECOMMENDATION);
      assert.deepEqual(ok(await call(vendors.C, 'GET', '/work-orders')), [], 'no work order exists yet');
      assert.deepEqual(ok(await call(manager, 'GET', '/work-orders')), []);

      // The recommended vendor is not told, and no vendor sees the manager's reasoning.
      const own = ok(await call(vendors.C, 'GET', `/quotations/${quotes.C}`));
      assert.equal(own.status, 'SUBMITTED');
      assert.equal(own.recommendation_note, null);
      for (const key of ['A', 'B', 'C']) assert.equal(JSON.stringify(await detail(vendors[key], leak.id)).includes('3,500'), false);

      refused(await act(manager, leak.id, 'approve', { quotation_id: quotes.C }), 403, 'FORBIDDEN');
      refused(await act(manager, leak.id, 'reject', { reason: 'Not the manager\'s call' }), 403, 'FORBIDDEN');
      const pending = await detail(owner, leak.id);
      assert.ok(pending.allowed_actions.includes('approve'));
      assert.ok(pending.allowed_actions.includes('reject'));
    });

    it('lets the owner approve the recommended quotation, or another one only with a reason', async () => {
      refused(await act(owner, leak.id, 'approve', { quotation_id: quotes.B }), 422, 'JUSTIFICATION_REQUIRED');
      refused(await act(owner, leak.id, 'approve', { quotation_id: quotes.A }), 422, 'JUSTIFICATION_REQUIRED');
      assert.equal((await detail(owner, leak.id)).status, 'OWNER_APPROVAL');

      const approved = ok(await act(owner, leak.id, 'approve', { quotation_id: quotes.C }));
      assert.equal(approved.status, 'APPROVED');
      assert.equal(approved.approved_quotation_id, quotes.C);
      assert.equal(approved.approved_cost_amount, 23000 * RUPEE);
      assert.equal(approved.assigned_vendor_id, vendors.C.id);
      assert.equal(approved.work_order.status, 'ISSUED');
      assert.equal(approved.work_order.quotation_id, quotes.C);
      assert.equal(approved.work_order.vendor_id, vendors.C.id);
      assert.equal(approved.work_order.approved_amount, 23000 * RUPEE);
      assert.match(approved.work_order.work_order_no, /^WO-\d{4}-\d{6}$/);
      leakOrder = approved.work_order;

      const comparison = ok(await call(owner, 'GET', `/maintenance/${leak.id}/quotations`));
      assert.equal(comparison.approved_id, quotes.C);
      assert.deepEqual(Object.fromEntries(comparison.quotations.map((q) => [q.id, q.status])), { [quotes.A]: 'NOT_SELECTED', [quotes.B]: 'NOT_SELECTED', [quotes.C]: 'APPROVED' });
      refused(await act(owner, leak.id, 'approve', { quotation_id: quotes.C }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(owner, leak.id, 'reject', { reason: 'Changed my mind' }), 409, 'MAINTENANCE_INVALID_TRANSITION');

      // The others learn only that they were not chosen.
      const lost = ok(await call(vendors.A, 'GET', `/quotations/${quotes.A}`));
      assert.equal(lost.status, 'NOT_SELECTED');
      const seen = await detail(vendors.A, leak.id);
      assert.equal(seen.assigned_vendor_id, null);
      assert.equal(seen.assigned_vendor_name, null);
      assert.equal(seen.approved_cost_amount, null);
      assert.equal(seen.approved_quotation_id, null);
      assert.equal(seen.work_order, null);
      assert.equal(JSON.stringify(seen).includes(vendors.C.name), false);
      refused(await call(vendors.A, 'POST', `/quotations/${quotes.A}/revise`), 409);
    });

    it('gives the work order to the chosen vendor only', async () => {
      const rows = ok(await call(vendors.C, 'GET', '/work-orders'));
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, leakOrder.id);
      assert.equal(rows[0].status, 'ISSUED');
      assert.equal(rows[0].address, null, 'the address is given after the vendor accepts');
      assert.deepEqual(rows[0].allowed_actions.sort(), ['accept', 'decline']);
      assert.deepEqual(ok(await call(vendors.A, 'GET', '/work-orders')), []);
      refused(await call(vendors.A, 'GET', `/work-orders/${leakOrder.id}`), 404, 'NOT_FOUND');
      refused(await order(vendors.A, leakOrder.id, 'accept'), 404, 'NOT_FOUND');
      refused(await order(vendors.B, leakOrder.id, 'start', { before_file_ids: [] }), 404, 'NOT_FOUND');
      refused(await order(manager, leakOrder.id, 'accept'), 403, 'FORBIDDEN');
    });

    it('needs acceptance before work starts, and a photo before and after', async () => {
      const before1 = await photo(vendors.C);
      refused(await order(vendors.C, leakOrder.id, 'start', { before_file_ids: [before1] }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      refused(await order(vendors.C, leakOrder.id, 'complete', { completion_note: 'Done already' }), 409, 'WORK_ORDER_INVALID_TRANSITION');

      const accepted = ok(await order(vendors.C, leakOrder.id, 'accept'));
      assert.equal(accepted.status, 'ACCEPTED');
      assert.match(accepted.address, /14 Lake Road/);
      refused(await order(vendors.C, leakOrder.id, 'accept'), 409, 'WORK_ORDER_INVALID_TRANSITION');
      refused(await order(vendors.C, leakOrder.id, 'decline', { reason: 'Changed my mind' }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      const planned = ok(await order(vendors.C, leakOrder.id, 'schedule', { scheduled_start_at: new Date(Date.now() + 86_400_000).toISOString() }));
      assert.equal(planned.status, 'SCHEDULED');
      refused(await order(vendors.C, leakOrder.id, 'schedule', { scheduled_start_at: '2020-01-01T10:00:00Z' }), 422, 'VALIDATION_FAILED');

      // The photo of the problem that came with the request is not a "before" photo of the work.
      refused(await order(vendors.C, leakOrder.id, 'start', {}), 422, 'EVIDENCE_REQUIRED');
      refused(await order(vendors.C, leakOrder.id, 'start', { before_file_ids: [] }), 422, 'EVIDENCE_REQUIRED');
      const pending = ok(await call(vendors.C, 'POST', '/files/upload-url', { original_name: 'x.png', mime_type: 'image/png', size_bytes: PNG.length, purpose: 'MAINTENANCE' }));
      refused(await order(vendors.C, leakOrder.id, 'start', { before_file_ids: [pending.file_id] }), 422, 'FILE_NOT_CLEAN');
      assert.equal((await detail(manager, leak.id)).status, 'APPROVED');

      const started = ok(await order(vendors.C, leakOrder.id, 'start', { before_file_ids: [before1] }));
      assert.equal(started.status, 'IN_PROGRESS');
      assert.ok(started.started_at);
      assert.equal((await detail(manager, leak.id)).status, 'WORK_IN_PROGRESS');
      refused(await order(vendors.C, leakOrder.id, 'start', { before_file_ids: [before1] }), 409, 'WORK_ORDER_INVALID_TRANSITION');

      refused(await order(vendors.C, leakOrder.id, 'complete', { completion_note: 'Joint replaced and ceiling restored.' }), 422, 'EVIDENCE_REQUIRED');
      refused(await order(vendors.C, leakOrder.id, 'complete', { after_file_ids: [before1], completion_note: 'Joint replaced and ceiling restored.' }), 422, 'EVIDENCE_REQUIRED');
      refused(await order(vendors.C, leakOrder.id, 'complete', { after_file_ids: [await photo(vendors.C)] }), 422, 'VALIDATION_FAILED');
      const done = ok(await order(vendors.C, leakOrder.id, 'complete', { after_file_ids: [await photo(vendors.C)], completion_note: 'Joint replaced and ceiling restored.' }));
      assert.equal(done.status, 'COMPLETED');
      assert.equal(done.completion_note, 'Joint replaced and ceiling restored.');
      assert.deepEqual(done.attachments.map((a) => a.stage).sort(), ['AFTER', 'BEFORE', 'REPORTED']);

      const request = await detail(manager, leak.id);
      assert.equal(request.status, 'COMPLETED');
      assert.ok(request.allowed_actions.includes('verify'));
      assert.ok(request.allowed_actions.includes('reopen'));
      refused(await act(manager, leak.id, 'close', { actual_cost_amount: 23000 * RUPEE }), 409, 'MAINTENANCE_INVALID_TRANSITION');
    });

    it('is verified, then closed with the actual cost as exactly one expense', async () => {
      refused(await act(manager, leak.id, 'verify', { rating: 9 }), 422, 'VALIDATION_FAILED');
      const verified = ok(await act(manager, leak.id, 'verify', { rating: 5, note: 'Checked on site. Dry.' }));
      assert.equal(verified.status, 'VERIFIED');
      assert.equal(verified.tenant_rating, 5);
      assert.equal(verified.work_order.status, 'VERIFIED');
      assert.equal(verified.work_order.warranty_until, addDays(today, 365), 'the warranty runs for the 365 days the quotation promised');
      refused(await act(manager, leak.id, 'verify', {}), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(manager, leak.id, 'reopen', { reason: 'Too late to reopen' }), 409, 'MAINTENANCE_INVALID_TRANSITION');

      refused(await act(manager, leak.id, 'close', {}), 422, 'ACTUAL_COST_REQUIRED');
      refused(await act(manager, leak.id, 'close', { actual_cost_amount: 24000 * RUPEE }), 403, 'APPROVAL_LIMIT_EXCEEDED');
      const closed = ok(await act(manager, leak.id, 'close', { actual_cost_amount: 23000 * RUPEE, vendor_invoice_no: 'CF/2026/0418' }));
      assert.equal(closed.status, 'CLOSED');
      assert.equal(closed.actual_cost_amount, 23000 * RUPEE);
      assert.ok(closed.closed_at);
      assert.equal(closed.work_order.status, 'CLOSED');
      assert.equal(closed.work_order.actual_amount, 23000 * RUPEE);
      assert.equal(closed.work_order.vendor_invoice_no, 'CF/2026/0418');
      assert.deepEqual(closed.allowed_actions, ['comment']);
      assert.deepEqual(closed.history.map((h) => h.to_status), [
        'CREATED', 'TRIAGED', 'ASSIGNED', 'QUOTATION_REQUIRED', 'QUOTATION_RECEIVED', 'OWNER_APPROVAL', 'APPROVED', 'WORK_IN_PROGRESS', 'COMPLETED', 'VERIFIED', 'CLOSED',
      ]);
      refused(await act(manager, leak.id, 'close', { actual_cost_amount: 23000 * RUPEE }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(owner, leak.id, 'cancel', { reason: 'Cannot cancel a closed job' }), 409, 'MAINTENANCE_INVALID_TRANSITION');

      const expenses = ok(await call(manager, 'GET', `/expenses?property_id=${propertyId}`)).filter((e) => e.work_order_id === leakOrder.id);
      assert.equal(expenses.length, 1);
      leakExpenseId = expenses[0].id;
      assert.match(expenses[0].expense_no, /^EXP-\d{4}-\d{6}$/);
      assert.equal(expenses[0].category, 'MAINTENANCE');
      assert.equal(expenses[0].total_amount, 23000 * RUPEE);
      assert.equal(expenses[0].vendor_id, vendors.C.id);
      assert.equal(expenses[0].unit_id, unitId);
      assert.equal(expenses[0].status, 'APPROVED');
      assert.equal(ok(await call(manager, 'GET', `/vendors/${vendors.C.id}`)).jobs_completed, 1);
    });

    it('rates the vendor once per person for a finished job', async () => {
      refused(await call(owner, 'POST', `/vendors/${vendors.A.id}/ratings`, { work_order_id: leakOrder.id, rating: 5 }), 422, 'VALIDATION_FAILED');
      refused(await call(owner, 'POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 6 }), 422, 'VALIDATION_FAILED');
      const first = ok(await call(owner, 'POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 4, comment: 'Clean work.' }), 201);
      assert.equal(first.rating_avg, 4);
      assert.equal(first.rating_count, 1);
      refused(await call(owner, 'POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 1 }), 409);
      const second = ok(await call(manager, 'POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 5 }), 201);
      assert.equal(second.rating_avg, 4.5);
      assert.equal(second.rating_count, 2);
      refused(await call(vendors.C, 'POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 5 }), 403, 'FORBIDDEN');
    });

    it('records what the vendor was paid, never more than the job cost', async () => {
      const part = ok(await order(manager, leakOrder.id, 'record-payment', { amount: 10000 * RUPEE, mode: 'BANK_TRANSFER', reference: 'NEFT 482100' }));
      assert.equal(part.payment_status, 'PARTIALLY_PAID');
      assert.equal(part.paid_amount, 10000 * RUPEE);
      refused(await order(manager, leakOrder.id, 'record-payment', { amount: 14000 * RUPEE, mode: 'UPI' }), 422, 'PAYMENT_EXCEEDS_AMOUNT');
      refused(await order(manager, leakOrder.id, 'record-payment', { amount: 0, mode: 'UPI' }), 422, 'VALIDATION_FAILED');
      refused(await order(vendors.C, leakOrder.id, 'record-payment', { amount: 13000 * RUPEE, mode: 'UPI' }), 403, 'FORBIDDEN');
      const full = ok(await order(manager, leakOrder.id, 'record-payment', { amount: 13000 * RUPEE, mode: 'UPI', reference: 'UPI 6204418831' }));
      assert.equal(full.payment_status, 'PAID');
      assert.equal(full.paid_amount, 23000 * RUPEE);
      assert.equal(full.allowed_actions.includes('record_payment'), false);
      assert.equal(ok(await call(manager, 'GET', `/expenses/${leakExpenseId}`)).status, 'PAID');
    });

    it('filters the lists', async () => {
      const ids = async (query) => ok(await call(manager, 'GET', `/maintenance${query}`)).map((row) => row.id);
      assert.ok((await ids('?status=CLOSED')).includes(leak.id));
      assert.equal((await ids('?open=true')).includes(leak.id), false);
      assert.ok((await ids(`?property_id=${propertyId}&priority=P2`)).includes(leak.id));
      assert.equal((await ids('?priority=P4')).includes(leak.id), false);
      refused(await call(manager, 'GET', '/maintenance?status=NOPE'), 422, 'VALIDATION_FAILED');
      assert.deepEqual(ok(await call(manager, 'GET', '/work-orders?status=CLOSED')).map((row) => row.id), [leakOrder.id]);
      assert.deepEqual(ok(await call(manager, 'GET', '/work-orders?status=ISSUED')), []);
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('direct assignment and variations', () => {
    it('assigns a vendor without quotations only within the limit', async () => {
      tapRequest = await raise(manager, { title: 'Wash basin tap leaking at the base' });
      const triaged = ok(await act(manager, tapRequest.id, 'triage', { priority: 'P3', estimated_cost_amount: 4000 * RUPEE }));
      assert.equal(triaged.requires_quotation, false, 'an estimate within the limit needs no quotations');
      refused(await act(manager, tapRequest.id, 'assign', { vendor_id: vendors.A.id, amount: 6000 * RUPEE }), 422, 'DIRECT_ASSIGN_LIMIT_EXCEEDED');
      refused(await act(manager, tapRequest.id, 'assign', { vendor_id: suspendedVendorId, amount: 4000 * RUPEE }), 422, 'VENDOR_NOT_ACTIVE');
      assert.equal((await detail(manager, tapRequest.id)).status, 'TRIAGED');

      const assigned = ok(await act(manager, tapRequest.id, 'assign', { vendor_id: vendors.A.id, scope: 'Replace the basin tap and its connector hose.', amount: 4000 * RUPEE }));
      assert.equal(assigned.status, 'ASSIGNED');
      assert.equal(assigned.assigned_vendor_id, vendors.A.id);
      assert.equal(assigned.approved_cost_amount, 4000 * RUPEE);
      assert.equal(assigned.work_order.status, 'ISSUED');
      assert.equal(assigned.work_order.quotation_id, null);
      assert.equal(assigned.work_order.scope, 'Replace the basin tap and its connector hose.');
      assert.equal(assigned.work_order.approved_amount, 4000 * RUPEE);
      tapOrder = assigned.work_order;
      const respondInHours = (Date.parse(tapOrder.respond_by) - Date.now()) / 3_600_000;
      assert.ok(respondInHours > 23 && respondInHours <= 24);

      refused(await act(manager, tapRequest.id, 'quotation-request', { vendor_ids: [vendors.B.id, vendors.C.id] }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(manager, tapRequest.id, 'assign', { vendor_id: vendors.B.id, amount: 4000 * RUPEE }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      // A vendor who was neither invited nor assigned cannot reach the request at all.
      refused(await call(vendors.C, 'GET', `/maintenance/${tapRequest.id}`), 404, 'NOT_FOUND');
      refused(await call(vendors.C, 'GET', `/maintenance/${tapRequest.id}/comments`), 404, 'NOT_FOUND');
      refused(await call(vendors.C, 'POST', `/maintenance/${tapRequest.id}/comments`, { body: 'Can I have this job?' }), 404, 'NOT_FOUND');
      refused(await call(vendors.C, 'GET', `/work-orders/${tapOrder.id}`), 404, 'NOT_FOUND');
    });

    it('allows more for an emergency, up to the emergency limit', async () => {
      burstRequest = await raise(manager, { category: 'WATER_LEAKAGE', title: 'Burst pipe flooding the corridor' });
      const triaged = ok(await act(manager, burstRequest.id, 'triage', { priority: 'P1', is_emergency: true, estimated_cost_amount: 12000 * RUPEE }));
      assert.equal(triaged.is_emergency, true);
      refused(await act(manager, burstRequest.id, 'assign', { vendor_id: vendors.B.id, amount: 16000 * RUPEE }), 422, 'DIRECT_ASSIGN_LIMIT_EXCEEDED');
      const assigned = ok(await act(manager, burstRequest.id, 'assign', { vendor_id: vendors.B.id, scope: 'Stop the leak and replace the burst section.', amount: 12000 * RUPEE }));
      burstOrder = assigned.work_order;
      assert.equal(burstOrder.approved_amount, 12000 * RUPEE);
      const respondInHours = (Date.parse(burstOrder.respond_by) - Date.now()) / 3_600_000;
      assert.ok(respondInHours > 1 && respondInHours <= 2, 'a P1 work order is to be answered in two hours');
    });

    it('lets a manager approve a variation only within their limit', async () => {
      const accepted = ok(await order(vendors.A, tapOrder.id, 'accept', { scheduled_start_at: new Date().toISOString() }));
      assert.equal(accepted.status, 'SCHEDULED');
      refused(await order(vendors.A, tapOrder.id, 'variations', { amount: 3000 * RUPEE, reason: 'Hose is corroded' }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      ok(await order(vendors.A, tapOrder.id, 'start', { before_file_ids: [await photo(vendors.A)] }));
      assert.equal((await detail(manager, tapRequest.id)).status, 'WORK_IN_PROGRESS');

      const asked = ok(await order(vendors.A, tapOrder.id, 'variations', { amount: 3000 * RUPEE, reason: 'The connector hose and angle valve are corroded too.' }), 201);
      assert.equal(asked.variations.length, 1);
      assert.equal(asked.variations[0].status, 'REQUESTED');
      assert.equal(asked.variation_amount, 0, 'nothing is added until it is approved');
      const first = asked.variations[0].id;
      refused(await order(vendors.A, tapOrder.id, `variations/${first}/approve`, {}), 403, 'FORBIDDEN');
      refused(await order(manager, tapOrder.id, `variations/${tapOrder.id}/approve`, {}), 404, 'NOT_FOUND');
      assert.ok(ok(await call(manager, 'GET', `/work-orders/${tapOrder.id}`)).allowed_actions.includes('decide_variation'));

      // Rs 4,000 + Rs 3,000 is within the manager's Rs 10,000.
      const approved = ok(await order(manager, tapOrder.id, `variations/${first}/approve`, { note: 'Agreed on the phone.' }));
      assert.equal(approved.variation_amount, 3000 * RUPEE);
      assert.equal(approved.variations[0].status, 'APPROVED');
      assert.equal((await detail(manager, tapRequest.id)).approved_cost_amount, 7000 * RUPEE);
      refused(await order(manager, tapOrder.id, `variations/${first}/reject`, {}), 409, 'VARIATION_ALREADY_DECIDED');

      // A further Rs 5,000 would take the job to Rs 12,000: the owner has to decide.
      const again = ok(await order(vendors.A, tapOrder.id, 'variations', { amount: 5000 * RUPEE, reason: 'The basin waste pipe is cracked.' }), 201);
      const second = again.variations.find((v) => v.status === 'REQUESTED').id;
      refused(await order(manager, tapOrder.id, `variations/${second}/approve`, {}), 403, 'APPROVAL_LIMIT_EXCEEDED');

      ok(await order(vendors.A, tapOrder.id, 'complete', { after_file_ids: [await photo(vendors.A)], completion_note: 'Tap, hose and valve replaced. No leak.' }));
      refused(await order(vendors.A, tapOrder.id, 'variations', { amount: 100 * RUPEE, reason: 'One more thing' }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      ok(await act(manager, tapRequest.id, 'verify', {}));
      const waiting = await detail(manager, tapRequest.id);
      assert.equal(waiting.allowed_actions.includes('close'), false, 'not while a variation is undecided');
      refused(await act(manager, tapRequest.id, 'close', { actual_cost_amount: 7000 * RUPEE }), 409, 'VARIATION_PENDING');

      const decided = ok(await order(owner, tapOrder.id, `variations/${second}/approve`, {}));
      assert.equal(decided.variation_amount, 8000 * RUPEE);
      refused(await act(manager, tapRequest.id, 'close', { actual_cost_amount: 12500 * RUPEE }), 403, 'APPROVAL_LIMIT_EXCEEDED');
      const closed = ok(await act(manager, tapRequest.id, 'close', { actual_cost_amount: 12000 * RUPEE }));
      assert.equal(closed.status, 'CLOSED');
      assert.equal(closed.work_order.warranty_until, null, 'a direct assignment promises no warranty');
    });

    it('holds, resumes and reopens work', async () => {
      ok(await order(vendors.B, burstOrder.id, 'accept'));
      refused(await act(manager, burstRequest.id, 'hold', { reason: 'Not started yet' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      ok(await order(vendors.B, burstOrder.id, 'start', { before_file_ids: [await photo(vendors.B)] }));

      const asked = ok(await order(vendors.B, burstOrder.id, 'variations', { amount: 2000 * RUPEE, reason: 'A second section is weak as well.' }), 201);
      const rejected = ok(await order(manager, burstOrder.id, `variations/${asked.variations[0].id}/reject`, { note: 'Not now.' }));
      assert.equal(rejected.variations[0].status, 'REJECTED');
      assert.equal(rejected.variations[0].decision_note, 'Not now.');
      assert.equal(rejected.variation_amount, 0);

      refused(await act(manager, burstRequest.id, 'hold', {}), 422, 'VALIDATION_FAILED');
      const held = ok(await act(manager, burstRequest.id, 'hold', { reason: 'Waiting for the society to shut the main valve.' }));
      assert.equal(held.status, 'ON_HOLD');
      assert.equal(held.work_order.status, 'ON_HOLD');
      refused(await act(manager, burstRequest.id, 'hold', { reason: 'Again' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      const after1 = await photo(vendors.B);
      refused(await order(vendors.B, burstOrder.id, 'complete', { after_file_ids: [after1], completion_note: 'Done while on hold' }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      const resumed = ok(await act(manager, burstRequest.id, 'resume'));
      assert.equal(resumed.status, 'WORK_IN_PROGRESS');
      assert.equal(resumed.work_order.status, 'IN_PROGRESS');
      refused(await act(manager, burstRequest.id, 'resume'), 409, 'MAINTENANCE_INVALID_TRANSITION');

      ok(await order(vendors.B, burstOrder.id, 'complete', { after_file_ids: [after1], completion_note: 'Burst section replaced.' }));
      refused(await act(manager, burstRequest.id, 'reopen', {}), 422, 'VALIDATION_FAILED');
      const reopened = ok(await act(manager, burstRequest.id, 'reopen', { reason: 'Still dripping at the new joint.' }));
      assert.equal(reopened.status, 'WORK_IN_PROGRESS');
      assert.equal(reopened.completed_at, null);
      assert.equal(reopened.work_order.status, 'REWORK');
      assert.deepEqual(ok(await call(vendors.B, 'GET', `/work-orders/${burstOrder.id}`)).allowed_actions, ['start']);

      refused(await order(vendors.B, burstOrder.id, 'complete', { after_file_ids: [await photo(vendors.B)], completion_note: 'Without going back' }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      assert.equal(ok(await order(vendors.B, burstOrder.id, 'start', {})).status, 'IN_PROGRESS');
      // The photo from the first attempt does not prove the second.
      refused(await order(vendors.B, burstOrder.id, 'complete', { after_file_ids: [after1], completion_note: 'Joint tightened.' }), 422, 'EVIDENCE_REQUIRED');
      const done = ok(await order(vendors.B, burstOrder.id, 'complete', { after_file_ids: [await photo(vendors.B)], completion_note: 'Joint re-made and pressure tested.' }));
      assert.equal(done.status, 'COMPLETED');
      // Left COMPLETED: the scheduled job confirms it further down.
    });

    it('closes work done without a vendor at zero cost and with no expense', async () => {
      const request = await raise(manager, { category: 'CLEANING', title: 'Stairwell needs cleaning' });
      ok(await act(manager, request.id, 'triage', { priority: 'P4', requires_quotation: false }));
      ok(await act(manager, request.id, 'assign', {}));
      refused(await act(manager, request.id, 'start', {}), 422, 'EVIDENCE_REQUIRED');
      const started = ok(await act(manager, request.id, 'start', { before_file_ids: [await photo(manager)] }));
      assert.equal(started.status, 'WORK_IN_PROGRESS');
      assert.equal(started.work_order, null);
      ok(await act(manager, request.id, 'complete', { after_file_ids: [await photo(manager)], completion_note: 'Cleaned by the caretaker.' }));
      ok(await act(manager, request.id, 'verify', {}));
      refused(await act(manager, request.id, 'close', { actual_cost_amount: 500 * RUPEE }), 422, 'VALIDATION_FAILED');
      const before = ok(await call(owner, 'GET', '/expenses')).length;
      const closed = ok(await act(manager, request.id, 'close', { actual_cost_amount: 0 }));
      assert.equal(closed.status, 'CLOSED');
      assert.equal(closed.actual_cost_amount, 0);
      assert.equal(ok(await call(owner, 'GET', '/expenses')).length, before);
    });

    it('frees the request when a directly assigned vendor declines', async () => {
      const job = await raise(manager, { title: 'Balcony door handle is loose' });
      ok(await act(manager, job.id, 'triage', { priority: 'P4', estimated_cost_amount: 1200 * RUPEE }));
      const assigned = ok(await act(manager, job.id, 'assign', { vendor_id: vendors.A.id, amount: 1200 * RUPEE }));
      ok(await order(vendors.A, assigned.work_order.id, 'decline', { reason: 'Fully booked this month.' }));

      const freed = await detail(manager, job.id);
      assert.equal(freed.status, 'ASSIGNED');
      assert.equal(freed.assigned_vendor_id, null);
      assert.equal(freed.approved_cost_amount, null);
      assert.equal(freed.work_order, null);
      assert.ok(freed.allowed_actions.includes('assign'));
      assert.ok(freed.allowed_actions.includes('request_quotations'));
      // The vendor who declined keeps their own record of it and nothing else changes for them.
      assert.equal(ok(await call(vendors.A, 'GET', `/work-orders/${assigned.work_order.id}`)).status, 'DECLINED');
      refused(await order(vendors.A, assigned.work_order.id, 'accept'), 409, 'WORK_ORDER_INVALID_TRANSITION');

      const again = ok(await act(manager, job.id, 'assign', { vendor_id: vendors.B.id, amount: 1300 * RUPEE }));
      assert.equal(again.status, 'ASSIGNED');
      assert.equal(again.assigned_vendor_id, vendors.B.id);
      assert.equal(again.work_order.status, 'ISSUED');
      assert.notEqual(again.work_order.id, assigned.work_order.id);
      ok(await act(manager, job.id, 'cancel', { reason: 'Handled by the caretaker instead.' }));
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('rejection, a manager\'s own approval, and a declined work order', () => {
    let request;
    const mine = {};

    it('returns to quoting when the owner rejects the recommendation', async () => {
      request = await requestQuotes(['A', 'B'], { title: 'Overhead tank valve failed' });
      mine.A = (await quote('A', request.id, smallQuote(8000))).id;
      mine.B = (await quote('B', request.id, smallQuote(9000))).id;
      // The lowest total needs no explanation.
      const sent = ok(await act(manager, request.id, 'submit-for-approval', { recommended_quotation_id: mine.A }));
      assert.equal(sent.status, 'OWNER_APPROVAL');
      refused(await act(owner, request.id, 'reject', {}), 422, 'VALIDATION_FAILED');
      const rejected = ok(await act(owner, request.id, 'reject', { reason: 'Vendor A overran the last two jobs.' }));
      assert.equal(rejected.status, 'QUOTATION_REQUIRED', 'one quotation left is below the minimum of two');
      const comparison = ok(await call(manager, 'GET', `/maintenance/${request.id}/quotations`));
      assert.equal(comparison.quotations.find((q) => q.id === mine.A).status, 'REJECTED');
      assert.equal(comparison.quotations.find((q) => q.id === mine.B).status, 'SUBMITTED');
      assert.equal(comparison.recommended_id, null);
      assert.equal(comparison.lowest_total_id, mine.B, 'a rejected quotation is no longer compared');
      // The rejected vendor is not given the owner's reason.
      assert.equal(JSON.stringify([ok(await call(vendors.A, 'GET', `/quotations/${mine.A}`)), await detail(vendors.A, request.id)]).includes('overran'), false);
    });

    it('lets a manager approve within the limit, the lowest without a reason', async () => {
      const more = ok(await act(manager, request.id, 'quotation-request', { vendor_ids: [vendors.C.id] }));
      assert.equal(more.status, 'QUOTATION_REQUIRED');
      assert.equal(more.quotation_requests.length, 3);
      mine.C = (await quote('C', request.id, smallQuote(8500, 1, 180))).id;
      const received = await detail(manager, request.id);
      assert.equal(received.status, 'QUOTATION_RECEIVED');
      assert.ok(received.allowed_actions.includes('approve'), 'both are within the manager\'s limit');

      refused(await act(manager, request.id, 'approve', { quotation_id: mine.A, reason: 'Back to A' }), 409, 'QUOTATION_INVALID_TRANSITION');
      refused(await act(manager, request.id, 'approve', { quotation_id: mine.B }), 422, 'JUSTIFICATION_REQUIRED');
      const approved = ok(await act(manager, request.id, 'approve', { quotation_id: mine.C }));
      assert.equal(approved.status, 'APPROVED');
      assert.equal(approved.assigned_vendor_id, vendors.C.id);
      assert.equal(approved.approved_cost_amount, 8500 * RUPEE);
      assert.equal(approved.work_order.status, 'ISSUED');
    });

    it('reopens the other quotations when the chosen vendor declines the work order', async () => {
      const issued = await workOrderOf('C', request.id);
      refused(await order(vendors.C, issued.id, 'decline', {}), 422, 'VALIDATION_FAILED');
      const declined = ok(await order(vendors.C, issued.id, 'decline', { reason: 'No crew available this week.' }));
      assert.equal(declined.status, 'DECLINED');
      assert.deepEqual(declined.allowed_actions, []);

      const back = await detail(manager, request.id);
      assert.equal(back.status, 'QUOTATION_RECEIVED');
      assert.equal(back.assigned_vendor_id, null);
      assert.equal(back.approved_quotation_id, null);
      assert.equal(back.approved_cost_amount, null);
      assert.equal(back.work_order, null);
      const comparison = ok(await call(manager, 'GET', `/maintenance/${request.id}/quotations`));
      assert.equal(comparison.approved_id, null);
      assert.equal(comparison.quotations.some((q) => q.id === mine.C), false, 'the quotation of the vendor who declined is off the table');
      assert.equal(ok(await call(vendors.C, 'GET', `/quotations/${mine.C}`)).status, 'WITHDRAWN');
      assert.equal(comparison.quotations.find((q) => q.id === mine.B).status, 'SUBMITTED');
      assert.equal(comparison.lowest_total_id, mine.B);

      // One quotation left: not enough for a manager, but the owner may still decide.
      refused(await act(manager, request.id, 'approve', { quotation_id: mine.B }), 422, 'QUOTATION_MIN_NOT_MET');
      const approved = ok(await act(owner, request.id, 'approve', { quotation_id: mine.B }));
      assert.equal(approved.status, 'APPROVED');
      assert.equal(approved.assigned_vendor_id, vendors.B.id);
      assert.equal(approved.work_order.vendor_id, vendors.B.id);
      assert.equal(approved.work_order.status, 'ISSUED');
      assert.notEqual(approved.work_order.id, issued.id);
    });

    it('lets staff record the start and the end of work for the vendor', async () => {
      const issued = await workOrderOf('B', request.id);
      const before1 = await photo(manager);
      refused(await act(manager, request.id, 'start', { before_file_ids: [before1] }), 409, 'WORK_ORDER_INVALID_TRANSITION');
      ok(await order(vendors.B, issued.id, 'accept'));
      const started = ok(await act(manager, request.id, 'start', { before_file_ids: [before1] }));
      assert.equal(started.status, 'WORK_IN_PROGRESS');
      assert.equal(started.work_order.status, 'IN_PROGRESS');
      refused(await act(manager, request.id, 'complete', { completion_note: 'Valve replaced.' }), 422, 'EVIDENCE_REQUIRED');
      const done = ok(await act(manager, request.id, 'complete', { after_file_ids: [await photo(manager)], completion_note: 'Valve replaced, reported by phone.' }));
      assert.equal(done.status, 'COMPLETED');
      assert.equal(done.work_order.status, 'COMPLETED');
      // A rating is for finished, confirmed work.
      refused(await call(owner, 'POST', `/vendors/${vendors.B.id}/ratings`, { work_order_id: issued.id, rating: 5 }), 409, 'WORK_ORDER_INVALID_TRANSITION');
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('declining, revising, withdrawing and cancelling', () => {
    let request;
    let first;

    it('closes the window for a vendor who declined to quote', async () => {
      request = await requestQuotes(['A', 'B', 'C'], { title: 'Terrace waterproofing before the monsoon', category: 'CIVIL' });
      const invitation = await invitationOf('A', request.id);
      refused(await call(vendors.A, 'POST', `/quotation-requests/${invitation.id}/decline`, {}), 422, 'VALIDATION_FAILED');
      const declined = ok(await call(vendors.A, 'POST', `/quotation-requests/${invitation.id}/decline`, { reason: 'Too far from our area.' }));
      assert.equal(declined.status, 'DECLINED');
      refused(await call(vendors.A, 'POST', `/quotation-requests/${invitation.id}/decline`, { reason: 'Twice' }), 409);
      refused(await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitation.id, valid_until: validUntil, ...smallQuote(7000) }), 409, 'QUOTATION_WINDOW_CLOSED');
      assert.equal((await detail(manager, request.id)).quotation_requests.find((row) => row.vendor_id === vendors.A.id).status, 'DECLINED');
      assert.deepEqual(ok(await call(vendors.A, 'GET', '/quotation-requests?status=DECLINED')).map((row) => row.id), [invitation.id]);
    });

    it('replaces a submitted quotation only when its revision is submitted', async () => {
      first = await quote('B', request.id, smallQuote(9000));
      const revision = ok(await call(vendors.B, 'POST', `/quotations/${first.id}/revise`), 201);
      assert.equal(revision.status, 'DRAFT');
      assert.equal(revision.revision, 2);
      assert.equal(revision.total_amount, 9000 * RUPEE);
      assert.notEqual(revision.id, first.id);

      const during = ok(await call(manager, 'GET', `/maintenance/${request.id}/quotations`));
      assert.deepEqual(during.quotations.map((q) => q.id), [first.id], 'staff still see the submitted one');
      const cheaper = ok(await call(vendors.B, 'PUT', `/quotations/${revision.id}`, { ...smallQuote(8200), discount_amount: 200 * RUPEE }));
      assert.equal(cheaper.total_amount, 8000 * RUPEE);
      assert.equal(cheaper.discount_amount, 200 * RUPEE);
      ok(await call(vendors.B, 'POST', `/quotations/${revision.id}/submit`));

      const after = ok(await call(manager, 'GET', `/maintenance/${request.id}/quotations`));
      assert.equal(after.received, after.quotations.length);
      assert.equal(after.quotations.find((q) => q.id === revision.id).status, 'SUBMITTED');
      const old = after.quotations.find((q) => q.id === first.id);
      assert.ok(!old || old.status === 'SUPERSEDED');
      assert.equal(after.lowest_total_id, revision.id);
      assert.equal(ok(await call(vendors.B, 'GET', `/quotations/${first.id}`)).status, 'SUPERSEDED');
      first = revision;
    });

    it('lets a vendor withdraw, and tells nobody else why', async () => {
      const sent = await quote('C', request.id, smallQuote(9500));
      refused(await call(vendors.C, 'POST', `/quotations/${sent.id}/withdraw`, {}), 422, 'VALIDATION_FAILED');
      const withdrawn = ok(await call(vendors.C, 'POST', `/quotations/${sent.id}/withdraw`, { reason: 'Quoted for the wrong terrace.' }));
      assert.equal(withdrawn.status, 'WITHDRAWN');
      refused(await call(vendors.C, 'POST', `/quotations/${sent.id}/withdraw`, { reason: 'Twice' }), 409, 'QUOTATION_INVALID_TRANSITION');
      const state = await detail(manager, request.id);
      assert.equal(state.status, 'QUOTATION_RECEIVED', 'one quotation is still open');
      refused(await act(manager, request.id, 'submit-for-approval', { recommended_quotation_id: sent.id, note: 'Withdrawn one' }), 422);
      refused(await act(manager, request.id, 'submit-for-approval', { recommended_quotation_id: first.id }), 422, 'QUOTATION_MIN_NOT_MET');
    });

    it('cancels a request with everything that hangs on it', async () => {
      refused(await act(manager, request.id, 'cancel', {}), 422, 'VALIDATION_FAILED');
      refused(await act(vendors.B, request.id, 'cancel', { reason: 'Vendors cannot cancel' }), 403, 'FORBIDDEN');
      const cancelled = ok(await act(manager, request.id, 'cancel', { reason: 'The owner will redo the whole terrace next year.' }));
      assert.equal(cancelled.status, 'CANCELLED');
      assert.equal(cancelled.cancel_reason, 'The owner will redo the whole terrace next year.');
      assert.deepEqual(cancelled.allowed_actions, ['comment']);
      assert.equal(ok(await call(vendors.B, 'GET', `/quotations/${first.id}`)).status, 'NOT_SELECTED');

      refused(await act(manager, request.id, 'cancel', { reason: 'Twice' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(manager, request.id, 'triage', { priority: 'P1' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(manager, request.id, 'quotation-request', { vendor_ids: [vendors.A.id, vendors.B.id] }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await call(vendors.B, 'POST', `/quotations/${first.id}/revise`), 409);
      const invitation = await invitationOf('C', request.id);
      refused(await call(vendors.C, 'POST', '/quotations', { quotation_request_id: invitation.id, valid_until: validUntil, ...smallQuote(7000) }), 409, 'QUOTATION_WINDOW_CLOSED');
      refused(await call(manager, 'POST', `/maintenance/${request.id}/attachments`, { file_id: await photo(manager), stage: 'OTHER' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      // The reason for a cancellation is shown to the vendors who were involved.
      assert.equal((await detail(vendors.B, request.id)).cancel_reason, 'The owner will redo the whole terrace next year.');
    });

    it('takes no quotation after the time to respond has passed', async () => {
      const late = await raise(manager, { title: 'Intercom handset is dead', category: 'ELECTRICAL' });
      ok(await act(manager, late.id, 'triage', { priority: 'P3' }));
      ok(await act(manager, late.id, 'assign', {}));
      refused(await act(manager, late.id, 'quotation-request', { vendor_ids: [vendors.A.id, vendors.B.id], respond_by: new Date(Date.now() - 60_000).toISOString() }), 422, 'VALIDATION_FAILED');
      ok(await act(manager, late.id, 'quotation-request', { vendor_ids: [vendors.A.id, vendors.B.id], respond_by: new Date(Date.now() + 2500).toISOString() }));
      const invitation = await invitationOf('A', late.id);
      // A quotation that is already out of date when it is written is refused.
      refused(await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitation.id, valid_until: addDays(today, -1), ...smallQuote(5000) }), 422);
      const draft = ok(await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitation.id, valid_until: validUntil, ...smallQuote(5000) }), 201);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      refused(await call(vendors.A, 'POST', `/quotations/${draft.id}/submit`), 409, 'QUOTATION_WINDOW_CLOSED');
      const other = await invitationOf('B', late.id);
      refused(await call(vendors.B, 'POST', '/quotations', { quotation_request_id: other.id, valid_until: validUntil, ...smallQuote(5200) }), 409, 'QUOTATION_WINDOW_CLOSED');
      assert.equal((await detail(manager, late.id)).status, 'QUOTATION_REQUIRED');
      ok(await act(manager, late.id, 'cancel', { reason: 'Nobody quoted in time.' }));
      assert.equal(ok(await call(vendors.A, 'GET', `/quotations/${draft.id}`)).status, 'EXPIRED');
    });

    it('cancels a work order with its request', async () => {
      const job = await raise(manager, { title: 'Door closer is broken' });
      ok(await act(manager, job.id, 'triage', { priority: 'P4', estimated_cost_amount: 1500 * RUPEE }));
      const assigned = ok(await act(manager, job.id, 'assign', { vendor_id: vendors.A.id, amount: 1500 * RUPEE }));
      ok(await order(vendors.A, assigned.work_order.id, 'accept'));
      ok(await act(manager, job.id, 'cancel', { reason: 'The tenant fixed it themselves.' }));
      const gone = ok(await call(vendors.A, 'GET', `/work-orders/${assigned.work_order.id}`));
      assert.equal(gone.status, 'CANCELLED');
      assert.deepEqual(gone.allowed_actions, []);
      refused(await order(vendors.A, gone.id, 'start', { before_file_ids: [await photo(vendors.A)] }), 409, 'WORK_ORDER_INVALID_TRANSITION');
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('two people at once', () => {
    let request;
    let winner;

    it('lets exactly one approval through and issues one work order', async () => {
      request = await requestQuotes(['A', 'B'], { title: 'Parking light is out', category: 'ELECTRICAL' });
      const invitation = await invitationOf('A', request.id);
      const body = { quotation_request_id: invitation.id, valid_until: validUntil, ...smallQuote(6000) };
      const drafts = await Promise.all([call(vendors.A, 'POST', '/quotations', body), call(vendors.A, 'POST', '/quotations', body)]);
      assert.deepEqual(drafts.map((res) => res.status).sort(), [201, 409], 'one draft per vendor');
      const a = ok(await call(vendors.A, 'POST', `/quotations/${drafts.find((res) => res.status === 201).data.id}/submit`));
      const b = await quote('B', request.id, smallQuote(7000));

      const decisions = await Promise.all([
        act(owner, request.id, 'approve', { quotation_id: a.id }),
        act(owner, request.id, 'approve', { quotation_id: b.id, reason: 'Vendor B knows the wiring of this building.' }),
        act(manager, request.id, 'approve', { quotation_id: a.id }),
      ]);
      assert.deepEqual(decisions.map((res) => res.status).sort(), [200, 409, 409]);
      for (const res of decisions.filter((entry) => entry.status === 409)) assert.equal(res.body.code, 'MAINTENANCE_INVALID_TRANSITION');

      const comparison = ok(await call(manager, 'GET', `/maintenance/${request.id}/quotations`));
      assert.equal(comparison.quotations.filter((q) => q.status === 'APPROVED').length, 1);
      const orders = ok(await call(manager, 'GET', '/work-orders')).filter((row) => row.maintenance_request_id === request.id);
      assert.equal(orders.length, 1);
      assert.equal(orders[0].quotation_id, comparison.approved_id);
      winner = { key: orders[0].vendor_id === vendors.A.id ? 'A' : 'B', order: orders[0] };
      assert.equal((await detail(manager, request.id)).approved_quotation_id, comparison.approved_id);
    });

    it('records one start, one close and one expense however often they are sent', async () => {
      const vendor = vendors[winner.key];
      const accepts = await Promise.all([order(vendor, winner.order.id, 'accept'), order(vendor, winner.order.id, 'accept')]);
      assert.deepEqual(accepts.map((res) => res.status).sort(), [200, 409]);
      const before1 = await photo(vendor);
      const starts = await Promise.all([order(vendor, winner.order.id, 'start', { before_file_ids: [before1] }), order(vendor, winner.order.id, 'start', { before_file_ids: [before1] })]);
      assert.deepEqual(starts.map((res) => res.status).sort(), [200, 409]);
      ok(await order(vendor, winner.order.id, 'complete', { after_file_ids: [await photo(vendor)], completion_note: 'Fitting and driver replaced.' }));
      const verdicts = await Promise.all([act(manager, request.id, 'verify', {}), act(owner, request.id, 'reopen', { reason: 'Flickers when it rains.' })]);
      assert.deepEqual(verdicts.map((res) => res.status).sort(), [200, 409], 'confirmed or reopened, never both');
      if ((await detail(manager, request.id)).status !== 'VERIFIED') {
        ok(await order(vendor, winner.order.id, 'start', {}));
        ok(await order(vendor, winner.order.id, 'complete', { after_file_ids: [await photo(vendor)], completion_note: 'Sealed the fitting.' }));
        ok(await act(manager, request.id, 'verify', {}));
      }

      const jobsBefore = ok(await call(owner, 'GET', `/vendors/${vendor.id}`)).jobs_completed;
      const amount = winner.order.approved_amount;
      const closes = await Promise.all([
        act(manager, request.id, 'close', { actual_cost_amount: amount }),
        act(owner, request.id, 'close', { actual_cost_amount: amount }),
        act(manager, request.id, 'close', { actual_cost_amount: amount }),
      ]);
      assert.deepEqual(closes.map((res) => res.status).sort(), [200, 409, 409]);
      assert.equal(ok(await call(owner, 'GET', '/expenses')).filter((e) => e.work_order_id === winner.order.id).length, 1);
      assert.equal(ok(await call(owner, 'GET', `/vendors/${vendor.id}`)).jobs_completed, jobsBefore + 1);

      const ratings = await Promise.all([1, 2].map(() => call(owner, 'POST', `/vendors/${vendor.id}/ratings`, { work_order_id: winner.order.id, rating: 5 })));
      assert.deepEqual(ratings.map((res) => res.status).sort(), [201, 409]);
      const payments = await Promise.all([1, 2].map(() => order(manager, winner.order.id, 'record-payment', { amount, mode: 'CHEQUE', reference: 'Cheque 000417' })));
      assert.deepEqual(payments.map((res) => res.status).sort(), [200, 422], 'the same payment sent twice is not recorded twice');
      assert.equal(ok(await call(manager, 'GET', `/work-orders/${winner.order.id}`)).paid_amount, amount);
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('who can reach what', () => {
    it('answers 404 to another organization for everything', async () => {
      const reason = { reason: 'Not my organization' };
      const calls = [
        ['GET', `/maintenance/${leak.id}`],
        ['PUT', `/maintenance/${leak.id}`, { title: 'Taken over' }],
        ['POST', `/maintenance/${leak.id}/triage`, { priority: 'P1' }],
        ['POST', `/maintenance/${leak.id}/assign`, {}],
        ['POST', `/maintenance/${leak.id}/quotation-request`, { vendor_ids: [vendors.A.id, vendors.B.id] }],
        ['GET', `/maintenance/${leak.id}/quotations`],
        ['POST', `/maintenance/${leak.id}/submit-for-approval`, { recommended_quotation_id: quotes.B }],
        ['POST', `/maintenance/${leak.id}/approve`, { quotation_id: quotes.B }],
        ['POST', `/maintenance/${leak.id}/reject`, reason],
        ['POST', `/maintenance/${leak.id}/start`, {}],
        ['POST', `/maintenance/${leak.id}/complete`, { completion_note: 'Not mine' }],
        ['POST', `/maintenance/${leak.id}/hold`, reason],
        ['POST', `/maintenance/${leak.id}/resume`],
        ['POST', `/maintenance/${leak.id}/verify`, {}],
        ['POST', `/maintenance/${leak.id}/reopen`, reason],
        ['POST', `/maintenance/${leak.id}/close`, { actual_cost_amount: 0 }],
        ['POST', `/maintenance/${leak.id}/cancel`, reason],
        ['GET', `/maintenance/${leak.id}/comments`],
        ['POST', `/maintenance/${leak.id}/comments`, { body: 'Hello from outside' }],
        ['POST', `/maintenance/${leak.id}/attachments`, { file_id: leak.id, stage: 'OTHER' }],
        ['GET', `/quotations/${quotes.C}`],
        ['GET', `/work-orders/${leakOrder.id}`],
        ['POST', `/work-orders/${leakOrder.id}/variations/${leakOrder.id}/approve`, {}],
        ['POST', `/work-orders/${leakOrder.id}/variations/${leakOrder.id}/reject`, {}],
        ['POST', `/work-orders/${leakOrder.id}/record-payment`, { amount: 100, mode: 'UPI' }],
        ['GET', `/vendors/${vendors.C.id}`],
        ['PUT', `/vendors/${vendors.C.id}`, { status: 'BLOCKED' }],
        ['POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 1 }],
        ['GET', `/expenses/${leakExpenseId}`],
        ['PUT', `/expenses/${leakExpenseId}`, { description: 'Taken over' }],
        ['POST', `/expenses/${leakExpenseId}/void`, reason],
      ];
      for (const [method, path, body] of calls) {
        const res = await call(other, method, path, body);
        assert.equal(res.status, 404, `${method} ${path} answered ${res.status} ${JSON.stringify(res.body)}`);
        assert.equal(res.body.code, 'NOT_FOUND');
      }
      for (const path of ['/maintenance', '/work-orders', '/expenses', '/vendors']) assert.deepEqual(ok(await call(other, 'GET', path)), [], path);
      // A vendor or a property of another organization cannot be used either.
      refused(await call(other, 'POST', '/maintenance', { property_id: propertyId, category: 'PLUMBING', title: 'Not mine', description: 'Not my property.' }), 404, 'NOT_FOUND');
      refused(await call(other, 'POST', '/expenses', { property_id: propertyId, category: 'OTHER', description: 'Not mine', expense_date: today, amount: 100 }), 404, 'NOT_FOUND');
      // Nothing changed.
      assert.equal((await detail(owner, leak.id)).status, 'CLOSED');
      assert.equal(ok(await call(owner, 'GET', `/vendors/${vendors.C.id}`)).status, 'ACTIVE');
    });

    it('answers 404 to a manager who is not assigned to the property', async () => {
      assert.deepEqual(ok(await call(outsider, 'GET', '/maintenance')), []);
      assert.deepEqual(ok(await call(outsider, 'GET', '/work-orders')), []);
      assert.deepEqual(ok(await call(outsider, 'GET', '/expenses')), []);
      const calls = [
        ['GET', `/maintenance/${leak.id}`],
        ['GET', `/maintenance/${leak.id}/quotations`],
        ['GET', `/maintenance/${leak.id}/comments`],
        ['POST', `/maintenance/${leak.id}/comments`, { body: 'Looking around' }],
        ['POST', `/maintenance/${burstRequest.id}/verify`, {}],
        ['POST', `/maintenance/${burstRequest.id}/cancel`, { reason: 'Not my property' }],
        ['GET', `/quotations/${quotes.C}`],
        ['GET', `/work-orders/${leakOrder.id}`],
        ['POST', `/work-orders/${leakOrder.id}/record-payment`, { amount: 100, mode: 'UPI' }],
        ['GET', `/expenses/${leakExpenseId}`],
        ['PUT', `/expenses/${leakExpenseId}`, { description: 'Not my property' }],
        ['POST', `/vendors/${vendors.C.id}/ratings`, { work_order_id: leakOrder.id, rating: 1 }],
      ];
      for (const [method, path, body] of calls) {
        const res = await call(outsider, method, path, body);
        // Rating a work order outside the manager's properties is refused as an unknown work order.
        const expected = path.endsWith('/ratings') ? 422 : 404;
        assert.equal(res.status, expected, `${method} ${path} answered ${res.status} ${JSON.stringify(res.body)}`);
      }
      refused(await call(outsider, 'POST', '/expenses', { property_id: propertyId, category: 'OTHER', description: 'Not mine', expense_date: today, amount: 100 }), 404, 'NOT_FOUND');
      // Vendors belong to the organization, not to a property.
      assert.equal(ok(await call(outsider, 'GET', '/vendors?status=ACTIVE')).length, 3);
    });

    it('checks the role before anything else', async () => {
      refused(await api('GET', '/maintenance'), 401, 'UNAUTHENTICATED');
      refused(await api('GET', `/work-orders/${leakOrder.id}`), 401, 'UNAUTHENTICATED');
      refused(await call(vendors.C, 'POST', '/maintenance', { property_id: propertyId, category: 'PLUMBING', title: 'A vendor raising work', description: 'Not allowed.' }), 403, 'FORBIDDEN');
      refused(await act(vendors.C, leak.id, 'triage', { priority: 'P1' }), 403, 'FORBIDDEN');
      refused(await act(vendors.C, leak.id, 'approve', { quotation_id: quotes.C }), 403, 'FORBIDDEN');
      refused(await act(vendors.C, leak.id, 'verify', {}), 403, 'FORBIDDEN');
      refused(await act(vendors.C, leak.id, 'close', { actual_cost_amount: 0 }), 403, 'FORBIDDEN');
      refused(await call(vendors.C, 'GET', '/expenses'), 403, 'FORBIDDEN');
      refused(await call(manager, 'POST', '/quotations', { quotation_request_id: leak.id, valid_until: validUntil, ...smallQuote(5000) }), 403, 'FORBIDDEN');
      refused(await call(owner, 'GET', '/dashboards/vendor'), 403, 'FORBIDDEN');
      refused(await call(manager, 'GET', '/maintenance/not-an-id'), 404, 'NOT_FOUND');
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('expenses', () => {
    let expense;

    it('records an expense by hand for a property in scope', async () => {
      const body = { property_id: propertyId, unit_id: unitId, category: 'UTILITY', vendor_id: vendors.A.id, description: 'Water tanker for the common tank', expense_date: today, amount: 1800 * RUPEE, tax_amount: 90 * RUPEE, paid_by: 'MANAGER', payment_mode: 'UPI', payment_reference: 'UPI 7719' };
      expense = ok(await call(manager, 'POST', '/expenses', body), 201);
      assert.match(expense.expense_no, /^EXP-\d{4}-\d{6}$/);
      assert.equal(expense.total_amount, 1890 * RUPEE);
      assert.equal(expense.status, 'APPROVED');
      assert.equal(expense.work_order_id, null);
      assert.equal(expense.vendor_name, vendors.A.name);
      assert.equal(expense.unit_label, 'Lakeview Residency / A-302');

      refused(await call(manager, 'POST', '/expenses', { ...body, property_id: secondPropertyId, unit_id: null }), 404, 'NOT_FOUND');
      refused(await call(manager, 'POST', '/expenses', { ...body, amount: -5 }), 422, 'VALIDATION_FAILED');
      refused(await call(manager, 'POST', '/expenses', { ...body, vendor_id: propertyId }), 422, 'VALIDATION_FAILED');
      assert.ok(ok(await call(manager, 'GET', '/expenses?category=UTILITY')).some((e) => e.id === expense.id));
      assert.equal(ok(await call(manager, 'GET', '/expenses?category=INSURANCE')).length, 0);
    });

    it('edits and voids, with the owner alone deciding on a job\'s expense', async () => {
      const changed = ok(await api('PUT', `/expenses/${expense.id}`, { token: manager.token, body: { amount: 2000 * RUPEE, description: 'Two water tankers' }, headers: { 'If-Match': `"${expense.version}"` } }));
      assert.equal(changed.total_amount, 2090 * RUPEE);
      assert.equal(changed.description, 'Two water tankers');
      refused(await api('PUT', `/expenses/${expense.id}`, { token: manager.token, body: { amount: 1 }, headers: { 'If-Match': `"${expense.version}"` } }), 412, 'VERSION_CONFLICT');

      refused(await call(manager, 'PUT', `/expenses/${leakExpenseId}`, { description: 'Edited by the manager' }), 403, 'FORBIDDEN');
      assert.equal(ok(await call(owner, 'PUT', `/expenses/${leakExpenseId}`, { payment_reference: 'Ledger 12' })).payment_reference, 'Ledger 12');

      refused(await call(manager, 'POST', `/expenses/${expense.id}/void`, { reason: 'Entered twice' }), 403, 'FORBIDDEN');
      refused(await call(owner, 'POST', `/expenses/${expense.id}/void`, {}), 422, 'VALIDATION_FAILED');
      assert.equal(ok(await call(owner, 'POST', `/expenses/${expense.id}/void`, { reason: 'Entered twice' })).status, 'VOID');
      refused(await call(owner, 'POST', `/expenses/${expense.id}/void`, { reason: 'Again' }), 409);
      refused(await call(manager, 'PUT', `/expenses/${expense.id}`, { description: 'After the void' }), 409);
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('the maintenance cycle', () => {
    it('flags late requests, confirms unanswered work and expires quotation requests', async () => {
      const waiting = await requestQuotes(['A', 'B'], { title: 'Gate motor is noisy', category: 'ELECTRICAL' });
      const invitation = await invitationOf('A', waiting.id);
      refused(await call(manager, 'POST', '/admin/jobs/maintenance-cycle', {}), 403, 'FORBIDDEN');

      // Nothing is late today.
      const now = ok(await call(owner, 'POST', '/admin/jobs/maintenance-cycle', {}));
      assert.deepEqual([now.sla_breached, now.auto_verified, now.quotation_requests_expired], [0, 0, 0]);
      assert.equal((await detail(manager, burstRequest.id)).status, 'COMPLETED');

      const later = ok(await call(owner, 'POST', '/admin/jobs/maintenance-cycle', { as_of: new Date(Date.now() + 40 * 86_400_000).toISOString() }));
      // Late: the request still waiting for quotations. Not late: work that was finished in time, even if nobody confirmed it.
      assert.equal(later.sla_breached, 1);
      // The burst pipe and the tank valve were finished and never confirmed.
      assert.equal(later.auto_verified, 2);
      assert.equal(later.quotation_requests_expired, 2);

      const confirmed = await detail(manager, burstRequest.id);
      assert.equal(confirmed.status, 'VERIFIED');
      assert.equal(confirmed.work_order.status, 'VERIFIED');
      const last = confirmed.history.at(-1);
      assert.equal(last.to_status, 'VERIFIED');
      assert.equal(last.reason, 'Confirmed automatically');
      assert.equal(last.actor_name, null);
      assert.equal(confirmed.tenant_rating, null);
      assert.equal(confirmed.sla_breached, false, 'the work itself was finished in time');
      assert.ok(confirmed.allowed_actions.includes('close'), 'closing is still a person\'s act');

      const late = await detail(manager, waiting.id);
      assert.equal(late.sla_breached, true);
      assert.equal(late.status, 'QUOTATION_REQUIRED', 'the job never moves a request through the quotation steps');
      assert.ok(late.quotation_requests.every((row) => row.status === 'EXPIRED'));
      assert.equal((await detail(owner, leak.id)).sla_breached, false, 'a job closed in time is not flagged');
      refused(await call(vendors.A, 'POST', '/quotations', { quotation_request_id: invitation.id, valid_until: validUntil, ...smallQuote(6000) }), 409, 'QUOTATION_WINDOW_CLOSED');

      // Running it again finds nothing left to do.
      const again = ok(await call(owner, 'POST', '/admin/jobs/maintenance-cycle', { as_of: new Date(Date.now() + 40 * 86_400_000).toISOString() }));
      assert.deepEqual([again.sla_breached, again.auto_verified, again.quotation_requests_expired], [0, 0, 0]);
      // An expired invitation can be sent again.
      const resent = ok(await act(manager, waiting.id, 'quotation-request', { vendor_ids: [vendors.A.id, vendors.B.id] }));
      assert.ok(resent.quotation_requests.every((row) => row.status === 'SENT'));
      assert.equal(resent.quotation_requests.length, 2);
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('the tenant\'s side', () => {
    let tenancy = true;
    let tenant;
    let tenantId;
    let stranger;
    let request;
    let jobOrder;
    const skip = (t) => {
      if (!tenancy) t.skip('tenancy endpoints not available yet');
      return !tenancy;
    };

    async function onboard(name) {
      const phone = testPhone();
      const created = await call(owner, 'POST', '/tenants', { full_name: name, phone });
      if (created.status === 404) return null;
      ok(created, 201);
      ok(await call(owner, 'POST', `/tenants/${created.data.id}/submit-application`, { id_type: 'PAN', id_last4: '234F' }));
      ok(await call(owner, 'POST', `/tenants/${created.data.id}/approve`, {}));
      return { id: created.data.id, phone };
    }

    before(async () => {
      const first = await onboard('Kavya Menon');
      if (!first) {
        tenancy = false;
        return;
      }
      tenantId = first.id;
      const lease = ok(await call(owner, 'POST', '/leases', { unit_id: unitId, tenant_id: tenantId, start_date: month(0), end_date: addDays(month(12), -1), rent_amount: 25000 * RUPEE, rent_due_day: 5 }), 201);
      ok(await call(owner, 'POST', `/leases/${lease.id}/send-for-signature`));
      ok(await call(owner, 'POST', `/leases/${lease.id}/sign`));
      assert.equal(ok(await call(owner, 'POST', `/leases/${lease.id}/activate`)).status, 'ACTIVE');
      tenant = await signIn(first.phone);
      const second = await onboard('Rohan Iyer');
      stranger = await signIn(second.phone);
    });

    it('raises a request for the home on the lease, whatever ids are sent', async (t) => {
      if (skip(t)) return;
      const created = await call(tenant, 'POST', '/maintenance', {
        property_id: secondPropertyId,
        unit_id: null,
        category: 'ELECTRICAL',
        title: 'Bedroom fan regulator is burnt',
        description: 'The regulator of the bedroom fan smells burnt and the fan runs at one speed.',
        attachment_file_ids: [await photo(tenant)],
      });
      request = ok(created, 201);
      assert.equal(request.source, 'TENANT');
      assert.equal(request.property_id, propertyId);
      assert.equal(request.unit_id, unitId);
      assert.equal(request.tenant_id, tenantId);
      assert.equal(request.tenant_name, 'Kavya Menon');
      assert.equal(request.attachments.length, 1);
      assert.deepEqual([...request.allowed_actions].sort(), ['attach', 'cancel', 'comment', 'edit']);

      // An approved tenant without a lease has no home to raise a request for.
      refused(await call(stranger, 'POST', '/maintenance', { category: 'ELECTRICAL', title: 'No lease yet', description: 'There is no lease to attach this to.' }), 422, 'NO_ACTIVE_LEASE');
    });

    it('sees only their own requests and none of the staff tools', async (t) => {
      if (skip(t)) return;
      assert.deepEqual(ok(await call(tenant, 'GET', '/maintenance')).map((row) => row.id), [request.id]);
      assert.deepEqual(ok(await call(stranger, 'GET', '/maintenance')), []);
      // Requests about the same flat that staff raised, and another tenant's request, are not theirs.
      refused(await call(tenant, 'GET', `/maintenance/${leak.id}`), 404, 'NOT_FOUND');
      refused(await call(stranger, 'GET', `/maintenance/${request.id}`), 404, 'NOT_FOUND');
      refused(await act(stranger, request.id, 'cancel', { reason: 'Not mine to cancel' }), 404, 'NOT_FOUND');
      refused(await call(stranger, 'POST', `/maintenance/${request.id}/comments`, { body: 'Hello neighbour' }), 404, 'NOT_FOUND');

      refused(await act(tenant, request.id, 'triage', { priority: 'P1' }), 403, 'FORBIDDEN');
      refused(await act(tenant, request.id, 'assign', {}), 403, 'FORBIDDEN');
      refused(await act(tenant, request.id, 'approve', { quotation_id: quotes.C }), 403, 'FORBIDDEN');
      refused(await act(tenant, request.id, 'close', { actual_cost_amount: 0 }), 403, 'FORBIDDEN');
      refused(await call(tenant, 'GET', `/maintenance/${request.id}/quotations`), 403, 'FORBIDDEN');
      for (const path of ['/vendors', '/work-orders', '/expenses', '/quotation-requests', `/quotations/${quotes.C}`, `/work-orders/${leakOrder.id}`, '/dashboards/vendor']) {
        refused(await call(tenant, 'GET', path), 403, 'FORBIDDEN');
      }
    });

    it('may correct or cancel the request only until it is reviewed', async (t) => {
      if (skip(t)) return;
      const edited = ok(await call(tenant, 'PUT', `/maintenance/${request.id}`, { location_note: 'Bedroom facing the lake' }));
      assert.equal(edited.location_note, 'Bedroom facing the lake');
      const spare = ok(await call(tenant, 'POST', '/maintenance', { category: 'OTHER', title: 'Raised by mistake', description: 'Please ignore this one.' }), 201);
      assert.equal(ok(await act(tenant, spare.id, 'cancel', { reason: 'Raised by mistake.' })).status, 'CANCELLED');

      ok(await act(manager, request.id, 'triage', { priority: 'P3', estimated_cost_amount: 3000 * RUPEE }));
      refused(await call(tenant, 'PUT', `/maintenance/${request.id}`, { title: 'Too late' }), 409, 'MAINTENANCE_INVALID_TRANSITION');
      refused(await act(tenant, request.id, 'cancel', { reason: 'Changed my mind' }), 403, 'FORBIDDEN');
      const seen = await detail(tenant, request.id);
      assert.deepEqual([...seen.allowed_actions].sort(), ['attach', 'comment']);
      assert.equal(seen.estimated_cost_amount, null);
    });

    it('never sees costs, quotations or the work order, and the vendor sees the tenant only after accepting', async (t) => {
      if (skip(t)) return;
      const assigned = ok(await act(manager, request.id, 'assign', { vendor_id: vendors.A.id, scope: 'Replace the fan regulator.', amount: 3000 * RUPEE }));
      jobOrder = assigned.work_order;
      assert.equal(assigned.work_order.site_contact_name, 'Kavya Menon', 'staff see who to contact');

      // Before accepting: no tenant name, no contact, no address.
      const offered = ok(await call(vendors.A, 'GET', `/work-orders/${jobOrder.id}`));
      assert.equal(offered.site_contact_name, null);
      assert.equal(offered.site_contact_phone, null);
      assert.equal(offered.address, null);
      const blind = await detail(vendors.A, request.id);
      assert.equal(blind.tenant_id, null);
      assert.equal(blind.tenant_name, null);
      assert.equal(blind.raised_by_name, 'Tenant');
      assert.equal(JSON.stringify(blind).includes('Kavya'), false);

      const accepted = ok(await order(vendors.A, jobOrder.id, 'accept'));
      assert.equal(accepted.site_contact_name, 'Kavya Menon');
      assert.equal(accepted.site_contact_phone, tenant.phone);
      assert.equal((await detail(vendors.A, request.id)).tenant_name, 'Kavya Menon');
      refused(await order(vendors.A, jobOrder.id, 'variations', { amount: 0, reason: 'Nothing extra' }), 422, 'VALIDATION_FAILED');
      ok(await order(vendors.A, jobOrder.id, 'start', { before_file_ids: [await photo(vendors.A)] }));
      ok(await order(vendors.A, jobOrder.id, 'complete', { after_file_ids: [await photo(vendors.A)], completion_note: 'Regulator replaced.' }));
      ok(await call(vendors.A, 'POST', `/maintenance/${request.id}/attachments`, { file_id: await photo(vendors.A), stage: 'INVOICE', caption: 'Bill' }), 201);

      const seen = await detail(tenant, request.id);
      assert.equal(seen.status, 'COMPLETED');
      assert.equal(seen.estimated_cost_amount, null);
      assert.equal(seen.approved_cost_amount, null);
      assert.equal(seen.actual_cost_amount, null);
      assert.equal(seen.approved_quotation_id, null);
      assert.equal(seen.work_order, null);
      assert.deepEqual(seen.quotation_requests, []);
      assert.equal(seen.assigned_vendor_name, vendors.A.name, 'the tenant knows which business is coming');
      assert.equal(JSON.stringify(seen).includes('Contact A'), false, 'but not the name of the person');
      assert.deepEqual(seen.attachments.map((a) => a.stage).sort(), ['AFTER', 'BEFORE', 'REPORTED'], 'the invoice is not shown to the tenant');
      assert.equal(JSON.stringify(seen).includes(String(3000 * RUPEE)), false);
      assert.deepEqual([...seen.allowed_actions].sort(), ['attach', 'comment', 'reopen', 'verify']);
      const listed = ok(await call(tenant, 'GET', '/maintenance')).find((row) => row.id === request.id);
      assert.equal(listed.approved_cost_amount, null);
    });

    it('keeps the tenant\'s thread and the vendor\'s thread apart', async (t) => {
      if (skip(t)) return;
      ok(await call(tenant, 'POST', `/maintenance/${request.id}/comments`, { body: 'Please come after 6 pm.', visibility: 'TENANT_THREAD' }), 201);
      ok(await call(tenant, 'POST', `/maintenance/${request.id}/comments`, { body: 'The fan works now.' }), 201);
      ok(await call(manager, 'POST', `/maintenance/${request.id}/comments`, { body: 'Keep the bill under Rs 3,000.', visibility: 'VENDOR_THREAD' }), 201);
      ok(await call(manager, 'POST', `/maintenance/${request.id}/comments`, { body: 'Tenant has complained twice.', visibility: 'OWNER_THREAD' }), 201);
      refused(await call(tenant, 'POST', `/maintenance/${request.id}/comments`, { body: 'To the vendor thread', visibility: 'VENDOR_THREAD' }), 403, 'FORBIDDEN');
      refused(await call(tenant, 'POST', `/maintenance/${request.id}/comments`, { body: '' }), 422, 'VALIDATION_FAILED');

      const bodies = async (session) => ok(await call(session, 'GET', `/maintenance/${request.id}/comments`)).map((c) => c.body);
      assert.deepEqual(await bodies(tenant), ['Please come after 6 pm.', 'The fan works now.']);
      assert.deepEqual(await bodies(vendors.A), ['The fan works now.', 'Keep the bill under Rs 3,000.']);
      assert.equal((await bodies(owner)).length, 4);
      // Tenants add what they report; evidence of the work is the vendor's and the staff's.
      refused(await call(tenant, 'POST', `/maintenance/${request.id}/attachments`, { file_id: await photo(tenant), stage: 'AFTER' }), 403, 'FORBIDDEN');
      assert.equal(ok(await call(tenant, 'POST', `/maintenance/${request.id}/attachments`, { file_id: await photo(tenant), stage: 'OTHER', caption: 'Still humming' }), 201).stage, 'OTHER');
    });

    it('reopens work that is not right, then confirms it', async (t) => {
      if (skip(t)) return;
      refused(await act(stranger, request.id, 'verify', {}), 404, 'NOT_FOUND');
      const reopened = ok(await act(tenant, request.id, 'reopen', { reason: 'The fan still runs at one speed.' }));
      assert.equal(reopened.status, 'WORK_IN_PROGRESS');
      assert.equal(reopened.history.at(-1).reason, 'The fan still runs at one speed.');
      assert.equal(ok(await call(vendors.A, 'GET', `/work-orders/${jobOrder.id}`)).status, 'REWORK');
      refused(await act(tenant, request.id, 'verify', {}), 409, 'MAINTENANCE_INVALID_TRANSITION');

      ok(await order(vendors.A, jobOrder.id, 'start', {}));
      ok(await order(vendors.A, jobOrder.id, 'complete', { after_file_ids: [await photo(vendors.A)], completion_note: 'Capacitor replaced as well.' }));
      const verified = ok(await act(tenant, request.id, 'verify', { rating: 4, note: 'Works at all speeds.' }));
      assert.equal(verified.status, 'VERIFIED');
      assert.equal(verified.tenant_rating, 4);
      assert.deepEqual([...verified.allowed_actions].sort(), ['attach', 'comment']);

      const closed = ok(await act(manager, request.id, 'close', { actual_cost_amount: 2800 * RUPEE }));
      assert.equal(closed.actual_cost_amount, 2800 * RUPEE);
      const seen = await detail(tenant, request.id);
      assert.equal(seen.status, 'CLOSED');
      assert.equal(seen.actual_cost_amount, null);
      assert.equal(JSON.stringify(seen).includes(String(2800 * RUPEE)), false);
    });

    it('limits a tenant to ten new requests a day', async (t) => {
      if (skip(t)) return;
      let last;
      for (let i = 0; i < 9; i += 1) {
        last = await call(tenant, 'POST', '/maintenance', { category: 'OTHER', title: `Small thing ${i + 1}`, description: 'One more small thing to look at.' });
        if (last.status !== 201) break;
      }
      assert.equal(last.status, 429, 'two were raised above, so the ninth here is the eleventh');
    });
  });

  // -----------------------------------------------------------------------------------------------
  describe('the vendor dashboard and the audit trail', () => {
    it('summarizes a vendor\'s own work', async () => {
      const dashboard = ok(await call(vendors.C, 'GET', '/dashboards/vendor'));
      assert.equal(dashboard.completed_jobs_count, 1);
      assert.equal(dashboard.rating_avg, 4.5);
      for (const field of ['open_quotation_requests_count', 'quotations_submitted_count', 'active_work_orders_count']) assert.equal(typeof dashboard[field], 'number', field);
      assert.ok(Array.isArray(dashboard.quotation_requests));
      assert.ok(dashboard.work_orders.every((row) => row.vendor_id === vendors.C.id));
      const text = JSON.stringify(dashboard);
      for (const key of ['A', 'B']) assert.equal(text.includes(vendors[key].name), false);

      // Vendor B has one invitation waiting (the gate motor) and, after this, one work order to answer.
      const job = await raise(manager, { title: 'Bathroom door latch is stuck' });
      ok(await act(manager, job.id, 'triage', { priority: 'P4', estimated_cost_amount: 900 * RUPEE }));
      const assigned = ok(await act(manager, job.id, 'assign', { vendor_id: vendors.B.id, amount: 900 * RUPEE }));
      const busy = ok(await call(vendors.B, 'GET', '/dashboards/vendor'));
      assert.equal(busy.open_quotation_requests_count, 1);
      assert.equal(busy.quotation_requests.length, 1);
      assert.equal(busy.quotation_requests[0].title, 'Gate motor is noisy');
      assert.equal(busy.quotations_submitted_count, 0);
      assert.equal(busy.active_work_orders_count, 1);
      assert.deepEqual(busy.work_orders.map((row) => row.id), [assigned.work_order.id]);
    });

    it('records every step in an audit chain that still verifies', async () => {
      const logs = ok(await call(owner, 'GET', `/audit-logs?resource_id=${leak.id}`));
      const actions = logs.map((row) => row.action);
      for (const action of ['maintenance.created', 'maintenance.triaged', 'maintenance.submitted_for_approval', 'maintenance.approved', 'maintenance.closed']) {
        assert.ok(actions.includes(action), `audit entry ${action}`);
      }
      const approval = logs.find((row) => row.action === 'maintenance.approved');
      assert.equal(approval.old_value.status, 'OWNER_APPROVAL');
      assert.equal(approval.new_value.status, 'APPROVED');
      const quotationLogs = ok(await call(owner, 'GET', `/audit-logs?resource_id=${quotes.C}`)).map((row) => row.action);
      for (const action of ['quotation.recommended', 'quotation.approved']) assert.ok(quotationLogs.includes(action), `audit entry ${action}`);
      const orderLogs = ok(await call(owner, 'GET', `/audit-logs?resource_id=${leakOrder.id}`)).map((row) => row.action);
      for (const action of ['work_order.issued', 'work_order.accepted', 'work_order.started', 'work_order.completed', 'work_order.closed']) {
        assert.ok(orderLogs.includes(action), `audit entry ${action}`);
      }
      const verify = ok(await call(owner, 'GET', '/audit-logs/verify'));
      assert.equal(verify.valid, true);
      assert.ok(verify.checked > 100, `entries checked: ${verify.checked}`);
    });
  });
});
