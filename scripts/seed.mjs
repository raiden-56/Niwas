// Fills a fresh database with a demo portfolio by calling the running API, the way the apps do.
// Every rule the API enforces therefore applies to the demo data too.
//
//   npm run db:seed            (the API must be running in development mode)
//
// Every person, business and address here is invented. The phone numbers are from a range that is
// not issued to subscribers. Running it twice is safe: it stops if the demo owner already exists.
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

const BASE = process.env.API_URL ?? 'http://127.0.0.1:4000/api/v1';
const RUPEE = 100;
const RENT = 50000 * RUPEE;

// -- Small helpers --------------------------------------------------------------------------------

async function call(method, path, { token, body, raw, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const url = path.startsWith('/api/') ? new URL(path, BASE).toString() : `${BASE}${path}`;
  let res;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(`Cannot reach the API at ${BASE}. Start it first: npm run start:api`);
  }
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (res.status >= 400) {
    const fields = parsed?.errors ? ` ${JSON.stringify(parsed.errors)}` : '';
    throw new Error(`${method} ${path} failed: ${res.status} ${parsed?.code ?? ''} ${parsed?.detail ?? ''}${fields}`);
  }
  return parsed?.data ?? parsed;
}

async function challenge(phone) {
  const otp = await call('POST', '/auth/otp', { body: { phone } });
  if (!otp.dev_otp) throw new Error('The API is not showing development sign-in codes. The seed runs only against a development API (DEV_EXPOSE_OTP=true).');
  return otp;
}

async function signIn(phone) {
  const otp = await challenge(phone);
  const session = await call('POST', '/auth/login', { body: { challenge_id: otp.challenge_id, otp: otp.dev_otp } });
  return session.access_token;
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
/** First day of the month `n` months from the current one. */
function monthStart(n) {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}
function monthEnd(n) {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m + n, 0)).toISOString().slice(0, 10);
}
const earlier = (a, b) => (a < b ? a : b);
const inDays = (days) => new Date(Date.now() + days * 86_400_000);

/** A plain colour-gradient PNG, standing in for a photo taken on site. */
function photo([r, g, b], width = 480, height = 320) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    const shade = 1 - (y / height) * 0.45;
    for (let x = 0; x < width; x++) {
      const tint = 1 - (x / width) * 0.15;
      row[1 + x * 3] = Math.round(r * shade * tint);
      row[2 + x * 3] = Math.round(g * shade * tint);
      row[3 + x * 3] = Math.round(b * shade * tint);
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

async function upload(token, bytes, name, purpose = 'MAINTENANCE') {
  const target = await call('POST', '/files/upload-url', { token, body: { original_name: name, mime_type: 'image/png', size_bytes: bytes.length, purpose } });
  await call('PUT', target.upload_url, { raw: bytes, headers: target.headers });
  await call('POST', `/files/${target.file_id}/complete`, { token });
  return target.file_id;
}

const step = (text) => console.log(`  ${text}`);

// -- The demo portfolio ---------------------------------------------------------------------------

const PHONES = { owner: '+919000000001', manager: '+919000000002', tenant: '+919000000003', vendorA: '+919000000011', vendorB: '+919000000012', vendorC: '+919000000013' };

const PORTFOLIO = [
  { name: 'Lakeview Residency', type: 'APARTMENT', address: '14 Lake Road', locality: 'Indiranagar', pin: '560038', unit: 'A-302', unitType: '3BHK', tenant: 'Kavya Menon', phone: PHONES.tenant, extraUnit: { unit_number: 'A-303', type: '3BHK', expected_rent_amount: 48000 * RUPEE } },
  { name: 'Green Meadows Villa', type: 'VILLA', address: '7 Meadow Lane', locality: 'Whitefield', pin: '560066', unit: 'Villa 7', unitType: '4BHK_PLUS', tenant: 'Rahul Deshpande', phone: '+919000000101' },
  { name: 'Palm Court', type: 'APARTMENT', address: '22 Fifth Cross', locality: 'Koramangala', pin: '560034', unit: 'B-101', unitType: '3BHK', tenant: 'Sneha Kulkarni', phone: '+919000000102' },
  { name: 'Orchid Heights', type: 'APARTMENT', address: '9 Sector Two Main Road', locality: 'HSR Layout', pin: '560102', unit: '1204', unitType: '3BHK', tenant: 'Imran Sheikh', phone: '+919000000103' },
  { name: 'Maple House', type: 'INDEPENDENT_HOUSE', address: '31 Ninth Main', locality: 'Jayanagar', pin: '560041', unit: 'Ground floor', unitType: '3BHK', tenant: 'Priya Raman', phone: '+919000000104' },
  { name: 'Silver Oak Apartments', type: 'APARTMENT', address: '5 Outer Ring Road', locality: 'JP Nagar', pin: '560078', unit: 'C-504', unitType: '3BHK', tenant: 'Vikram Bose', phone: '+919000000105' },
  { name: 'Hillcrest', type: 'VILLA', address: '2 Hillcrest Drive', locality: 'Yelahanka', pin: '560064', unit: 'Villa 2', unitType: '4BHK_PLUS', tenant: 'Ananya Gupta', phone: '+919000000106' },
  { name: 'Tulip Enclave', type: 'APARTMENT', address: '18 Bridge Road', locality: 'Marathahalli', pin: '560037', unit: 'D-203', unitType: '2BHK', tenant: 'Farhan Qureshi', phone: '+919000000107' },
  { name: 'Cedar Square', type: 'COMMERCIAL', address: '40 MG Road', locality: 'MG Road', pin: '560001', unit: 'Office 3', unitType: 'OFFICE', tenant: 'Divya Pillai', phone: '+919000000108', extraUnit: { unit_number: 'Office 4', type: 'OFFICE', expected_rent_amount: 45000 * RUPEE } },
  { name: 'Banyan Tree Homes', type: 'APARTMENT', address: '11 Lakeside Avenue', locality: 'Hebbal', pin: '560024', unit: 'E-701', unitType: '3BHK', tenant: 'Nikhil Joshi', phone: '+919000000109' },
];

/**
 * The three quotations for the bathroom ceiling leak. The API works the totals out from these lines:
 *   Vendor A  material 14,000 + labour 9,000 + tax 3,000 = Rs 26,000, 4 days, 180-day warranty
 *   Vendor B  material 10,500 + labour 7,500 + tax 1,500 = Rs 19,500, 6 days, 90-day warranty
 *   Vendor C  material 12,500 + labour 8,000 + tax 2,500 = Rs 23,000, 3 days, 365-day warranty
 */
const item = (item_type, description, rupees, tax_rate_bp, quantity = 1, unit = 'lot') => ({ item_type, description, quantity, unit, unit_price_amount: Math.round((rupees * RUPEE) / quantity), tax_rate_bp });
const LEAK_QUOTES = {
  A: {
    items: [item('MATERIAL', 'Waterproofing membrane and sealant', 6000, 500), item('MATERIAL', 'CPVC pipes, joints and fittings', 6000, 1200), item('MATERIAL', 'Ceiling plaster, putty and paint', 2000, 1800), item('LABOUR', 'Trace the leak, re-lay pipe joint, re-plaster and paint', 9000, 1800)],
    estimated_days: 4,
    warranty_days: 180,
    notes: 'Includes opening the floor trap of the bathroom above. Work between 10 am and 6 pm.',
  },
  B: {
    items: [item('MATERIAL', 'Pipe joints, trap and sealant', 7500, 1800), item('MATERIAL', 'Plaster and putty', 3000, 500), item('LABOUR', 'Repair the leaking joint and patch the ceiling', 7500, 0)],
    estimated_days: 6,
    warranty_days: 90,
    notes: 'Painting of the patched area is not included.',
  },
  C: {
    items: [item('MATERIAL', 'Waterproofing membrane and chemical coating', 8000, 500), item('MATERIAL', 'CPVC pipes and fittings', 2500, 1200), item('MATERIAL', 'Ceiling putty and paint', 2000, 1800), item('LABOUR', 'Replace the joint, waterproof the floor above, restore the ceiling', 8000, 1800)],
    estimated_days: 3,
    warranty_days: 365,
    notes: 'Pressure test before closing the ceiling. One-year warranty on the waterproofing.',
  },
};
const simpleQuote = (rupees, labourRupees, days, warranty, notes) => ({
  items: [item('MATERIAL', 'Materials and fittings', rupees, 1800), item('LABOUR', 'Labour', labourRupees, 1800)],
  estimated_days: days,
  warranty_days: warranty,
  notes,
});

async function main() {
  console.log(`Seeding demo data through ${BASE}`);
  await call('GET', '/health');
  const existing = await call('GET', '/dev/demo-accounts');
  if (existing.some((account) => account.role === 'OWNER')) {
    console.log('The demo data is already there. To start again: npm run db:reset, restart the API, then npm run db:seed.');
    return;
  }

  // Owner, organization and manager
  const otp = await challenge(PHONES.owner);
  const registered = await call('POST', '/auth/register', {
    body: { challenge_id: otp.challenge_id, otp: otp.dev_otp, full_name: 'Meera Nair', organization_name: 'Nair Estates', organization_type: 'INDIVIDUAL_OWNER' },
  });
  const owner = registered.access_token;
  const managerMember = await call('POST', '/invitations', { token: owner, body: { full_name: 'Arjun Rao', phone: PHONES.manager, role: 'PROPERTY_MANAGER' } });
  step('Owner Meera Nair, organization Nair Estates, manager Arjun Rao');

  // Properties, units, tenants and leases
  const leaseStart = monthStart(-5);
  const leaseEnd = monthEnd(6);
  for (const entry of PORTFOLIO) {
    const property = await call('POST', '/properties', {
      token: owner,
      body: { name: entry.name, type: entry.type, address_line1: entry.address, locality: entry.locality, city: 'Bengaluru', state_code: 'KA', postal_code: entry.pin },
    });
    await call('PUT', `/properties/${property.id}`, { token: owner, body: { status: 'ACTIVE' } });
    await call('POST', `/properties/${property.id}/assignments`, { token: owner, body: { manager_user_id: managerMember.user_id, role: 'PRIMARY' } });
    const unit = await call('POST', `/properties/${property.id}/units`, {
      token: owner,
      body: { unit_number: entry.unit, type: entry.unitType, furnishing: 'SEMI_FURNISHED', expected_rent_amount: RENT },
    });
    if (entry.extraUnit) await call('POST', `/properties/${property.id}/units`, { token: owner, body: entry.extraUnit });

    const tenant = await call('POST', '/tenants', { token: owner, body: { full_name: entry.tenant, phone: entry.phone } });
    await call('POST', `/tenants/${tenant.id}/submit-application`, { token: owner, body: { id_type: 'PAN', id_last4: String(1000 + PORTFOLIO.indexOf(entry) * 137).slice(-4) } });
    await call('POST', `/tenants/${tenant.id}/approve`, { token: owner, body: {} });

    const isDemoTenant = entry.phone === PHONES.tenant;
    const lease = await call('POST', '/leases', {
      token: owner,
      body: {
        unit_id: unit.id,
        tenant_id: tenant.id,
        start_date: leaseStart,
        end_date: leaseEnd,
        rent_amount: RENT,
        security_deposit_amount: RENT * 2,
        rent_due_day: 5,
        grace_days: 5,
        late_fee_type: 'NONE',
        notice_period_days: 30,
        ...(isDemoTenant ? { partial_payment_allowed: true, min_partial_amount: 10000 * RUPEE } : {}),
      },
    });
    await call('POST', `/leases/${lease.id}/send-for-signature`, { token: owner });
    await call('POST', `/leases/${lease.id}/sign`, { token: owner });
    await call('POST', `/leases/${lease.id}/activate`, { token: owner });
    Object.assign(entry, { propertyId: property.id, unitId: unit.id, tenantId: tenant.id, leaseId: lease.id });
  }
  // One approved applicant with no lease yet, so the "Create lease" screen has someone to offer.
  const applicant = await call('POST', '/tenants', { token: owner, body: { full_name: 'Tara Bhatt', phone: '+919000000150' } });
  await call('POST', `/tenants/${applicant.id}/submit-application`, { token: owner, body: { id_type: 'DRIVING_LICENCE', id_last4: '0042' } });
  await call('POST', `/tenants/${applicant.id}/approve`, { token: owner, body: {} });
  step(`${PORTFOLIO.length} properties, ${PORTFOLIO.length + PORTFOLIO.filter((e) => e.extraUnit).length} units, ${PORTFOLIO.length} tenants on active leases at Rs 50,000 a month`);

  // Rent: earlier months fully paid; this month nine tenants paid in full and one paid half.
  const manager = await signIn(PHONES.manager);
  const thisMonth = monthStart(0);
  let reference = 482100;
  for (const entry of PORTFOLIO) {
    const invoices = await call('GET', `/invoices?lease_id=${entry.leaseId}`, { token: manager });
    for (const invoice of invoices.sort((a, b) => a.period_start.localeCompare(b.period_start))) {
      if (invoice.balance_amount <= 0 || invoice.period_start > thisMonth) continue;
      const current = invoice.period_start === thisMonth;
      if (current && entry === PORTFOLIO[1]) continue; // paid online below
      const amount = current && entry.phone === PHONES.tenant ? 25000 * RUPEE : invoice.balance_amount;
      await call('POST', '/payments/offline', {
        token: manager,
        body: { invoice_id: invoice.id, amount, mode: 'BANK_TRANSFER', reference: `NEFT ${reference++}`, paid_on: earlier(invoice.due_date, today) },
      });
    }
  }
  // One payment goes through the sandbox gateway, so the settlement trail has an entry.
  const onlineTenant = await signIn(PORTFOLIO[1].phone);
  const due = (await call('GET', `/invoices?lease_id=${PORTFOLIO[1].leaseId}`, { token: onlineTenant })).find((invoice) => invoice.period_start === thisMonth);
  const online = await call('POST', '/payments/create', { token: onlineTenant, body: { invoice_id: due.id, amount: due.balance_amount }, headers: { 'Idempotency-Key': randomUUID() } });
  await call('POST', `${new URL(online.checkout.checkout_url).pathname}/success`);
  step('Rent history recorded: this month Rs 4,75,000 collected of Rs 5,00,000, Rs 25,000 pending from one tenant');

  // Vendors
  const vendors = {};
  for (const [key, vendor] of Object.entries({
    A: { business_name: 'Apex Plumbing Co. (Vendor A)', contact_name: 'Suresh Naik', phone: PHONES.vendorA },
    B: { business_name: 'Bluewater Plumbers (Vendor B)', contact_name: 'Joseph Mathew', phone: PHONES.vendorB },
    C: { business_name: 'ClearFlow Waterproofing (Vendor C)', contact_name: 'Harpreet Gill', phone: PHONES.vendorC },
  })) {
    const created = await call('POST', '/vendors', { token: manager, body: { ...vendor, categories: ['PLUMBING', 'WATER_LEAKAGE', 'CIVIL'], service_areas: ['Bengaluru'] } });
    vendors[key] = { id: created.id, token: await signIn(vendor.phone) };
  }
  step('Three vendors: A, B and C');

  const property = (name) => PORTFOLIO.find((entry) => entry.name === name);
  const raise = (token, body) => call('POST', '/maintenance', { token, body });
  const triage = (id, body) => call('POST', `/maintenance/${id}/triage`, { token: manager, body });
  const validUntil = inDays(21).toISOString().slice(0, 10);

  /** Sends the request to the vendors and has each of them submit the given quotation. */
  async function collectQuotes(requestId, quotes, scopeNote) {
    await call('POST', `/maintenance/${requestId}/assign`, { token: manager, body: {} });
    await call('POST', `/maintenance/${requestId}/quotation-request`, {
      token: manager,
      body: { vendor_ids: Object.keys(quotes).map((key) => vendors[key].id), scope_note: scopeNote, respond_by: inDays(2).toISOString() },
    });
    for (const [key, quote] of Object.entries(quotes)) {
      if (!quote) continue;
      const invitations = await call('GET', '/quotation-requests', { token: vendors[key].token });
      const invitation = invitations.find((row) => row.maintenance_request_id === requestId);
      await call('GET', `/quotation-requests/${invitation.id}`, { token: vendors[key].token });
      const draft = await call('POST', '/quotations', { token: vendors[key].token, body: { quotation_request_id: invitation.id, valid_until: validUntil, ...quote } });
      await call('POST', `/quotations/${draft.id}/submit`, { token: vendors[key].token });
    }
  }
  async function recommend(requestId, vendorKey, note) {
    const comparison = await call('GET', `/maintenance/${requestId}/quotations`, { token: manager });
    const chosen = comparison.quotations.find((quotation) => quotation.vendor_id === vendors[vendorKey].id);
    await call('POST', `/maintenance/${requestId}/submit-for-approval`, { token: manager, body: { recommended_quotation_id: chosen.id, note } });
    return comparison;
  }

  // 1. The bathroom ceiling leak, raised by the tenant with a photo. Three quotations, waiting for the owner.
  const tenant = await signIn(PHONES.tenant);
  const leakPhoto = await upload(tenant, photo([138, 126, 104]), 'ceiling-leak.png');
  const leak = await raise(tenant, {
    category: 'WATER_LEAKAGE',
    title: 'Bathroom ceiling is leaking',
    description: 'Water has been dripping from the ceiling of the master bathroom for two days. There is a damp patch about two feet wide and the paint is peeling.',
    location_note: 'Master bathroom, above the shower',
    attachment_file_ids: [leakPhoto],
  });
  await triage(leak.id, { priority: 'P2', requires_quotation: true, estimated_cost_amount: 25000 * RUPEE });
  await collectQuotes(leak.id, LEAK_QUOTES, 'Find the source in the bathroom above, repair it, and restore the ceiling. Quote materials and labour separately.');
  const leakComparison = await recommend(
    leak.id,
    'C',
    'Vendor C costs Rs 3,500 more than the lowest quotation but finishes in 3 days instead of 6, waterproofs the floor above, and gives a one-year warranty against 90 days.',
  );
  for (const quotation of leakComparison.quotations) step(`  ${quotation.vendor_name}: Rs ${(quotation.total_amount / RUPEE).toLocaleString('en-IN')}`);

  // 2 and 3. Two more requests waiting for the owner's approval.
  const tank = await raise(manager, {
    property_id: property('Hillcrest').propertyId,
    unit_id: property('Hillcrest').unitId,
    category: 'PLUMBING',
    title: 'Overhead tank inlet valve failed, tank overflows',
    description: 'The float valve on the overhead tank no longer shuts off. The tank overflows every morning when the pump runs. Valve and about six metres of corroded inlet pipe need replacing.',
    location_note: 'Terrace, overhead tank',
  });
  await triage(tank.id, { priority: 'P3', requires_quotation: true, estimated_cost_amount: 13000 * RUPEE });
  await collectQuotes(tank.id, { A: simpleQuote(8000, 4000, 2, 180, 'Brass float valve, CPVC inlet line.'), B: simpleQuote(7000, 4000, 3, 90, 'Standard float valve.') }, 'Replace the float valve and the corroded inlet pipe.');
  await recommend(tank.id, 'B', 'Lowest quotation, and the scope is the same.');

  const drain = await raise(manager, {
    property_id: property('Palm Court').propertyId,
    unit_id: property('Palm Court').unitId,
    category: 'PLUMBING',
    title: 'Kitchen drain line blocked and leaking into the cabinet',
    description: 'The kitchen sink drains very slowly and the trap under the sink leaks into the cabinet. The drain line to the shaft needs clearing and the trap and waste pipe need replacing.',
    location_note: 'Kitchen, under the sink',
  });
  await triage(drain.id, { priority: 'P2', requires_quotation: true, estimated_cost_amount: 11000 * RUPEE });
  await collectQuotes(drain.id, { B: simpleQuote(5500, 4500, 2, 90, 'Includes machine cleaning of the drain line.'), C: simpleQuote(6000, 4500, 1, 180, 'Same-day completion.') }, 'Clear the drain line and replace the trap and waste pipe.');
  await recommend(drain.id, 'B', 'Lowest quotation.');

  // 4. Just reported, not yet triaged.
  await raise(manager, {
    property_id: property('Orchid Heights').propertyId,
    unit_id: property('Orchid Heights').unitId,
    category: 'AC',
    title: 'Bedroom air conditioner is not cooling',
    description: 'The tenant reports that the split AC in the main bedroom runs but does not cool. It was last serviced over a year ago.',
    location_note: 'Main bedroom',
  });

  // 5. Triaged, waiting to be assigned.
  const light = await raise(manager, {
    property_id: property('Silver Oak Apartments').propertyId,
    unit_id: property('Silver Oak Apartments').unitId,
    category: 'ELECTRICAL',
    title: 'Balcony light fitting sparks when switched on',
    description: 'The balcony light sparks at the holder when switched on. The tenant has stopped using it.',
    location_note: 'Living room balcony',
  });
  await triage(light.id, { priority: 'P2', requires_quotation: false, estimated_cost_amount: 1200 * RUPEE });

  // 6. Quotations requested, none received yet. Vendors A and C can answer this one in the demo.
  const terrace = await raise(manager, {
    property_id: property('Maple House').propertyId,
    unit_id: property('Maple House').unitId,
    category: 'CIVIL',
    title: 'Terrace waterproofing before the monsoon',
    description: 'Hairline cracks across the terrace slab let water seep into the first-floor bedroom ceiling during heavy rain. The terrace is about 900 sq ft.',
    location_note: 'Terrace',
  });
  await triage(terrace.id, { priority: 'P4', requires_quotation: true, estimated_cost_amount: 60000 * RUPEE });
  await collectQuotes(terrace.id, { A: null, C: null }, 'Crack filling and a full waterproof coating for about 900 sq ft. State the warranty.');

  // 7. A small job given directly to a vendor, now in progress.
  const tap = await raise(manager, {
    property_id: property('Tulip Enclave').propertyId,
    unit_id: property('Tulip Enclave').unitId,
    category: 'PLUMBING',
    title: 'Wash basin tap leaking at the base',
    description: 'The tap on the common bathroom wash basin leaks at the base whenever it is opened.',
    location_note: 'Common bathroom',
  });
  await triage(tap.id, { priority: 'P3', requires_quotation: false, estimated_cost_amount: 1500 * RUPEE });
  await call('POST', `/maintenance/${tap.id}/assign`, { token: manager, body: { vendor_id: vendors.B.id, scope: 'Replace the basin tap and its connector hose.', amount: 1500 * RUPEE } });
  const workOrderFor = async (vendorKey, requestId) => (await call('GET', '/work-orders', { token: vendors[vendorKey].token })).find((order) => order.maintenance_request_id === requestId);
  const tapOrder = await workOrderFor('B', tap.id);
  await call('POST', `/work-orders/${tapOrder.id}/accept`, { token: vendors.B.token, body: { scheduled_start_at: inDays(0).toISOString() } });
  await call('POST', `/work-orders/${tapOrder.id}/start`, { token: vendors.B.token, body: { before_file_ids: [await upload(vendors.B.token, photo([92, 118, 140]), 'tap-before.png')] } });

  // A finished job, so the expense ledger and the vendor's record have something in them.
  const flush = await raise(manager, {
    property_id: property('Banyan Tree Homes').propertyId,
    unit_id: property('Banyan Tree Homes').unitId,
    category: 'PLUMBING',
    title: 'Flush valve in the guest toilet runs continuously',
    description: 'The cistern in the guest toilet does not stop filling. The flush valve needs replacing.',
    location_note: 'Guest toilet',
  });
  await triage(flush.id, { priority: 'P3', requires_quotation: false, estimated_cost_amount: 1800 * RUPEE });
  await call('POST', `/maintenance/${flush.id}/assign`, { token: manager, body: { vendor_id: vendors.A.id, scope: 'Replace the cistern flush valve.', amount: 1800 * RUPEE } });
  const flushOrder = await workOrderFor('A', flush.id);
  await call('POST', `/work-orders/${flushOrder.id}/accept`, { token: vendors.A.token, body: { scheduled_start_at: inDays(0).toISOString() } });
  await call('POST', `/work-orders/${flushOrder.id}/start`, { token: vendors.A.token, body: { before_file_ids: [await upload(vendors.A.token, photo([120, 110, 96]), 'cistern-before.png')] } });
  await call('POST', `/work-orders/${flushOrder.id}/complete`, {
    token: vendors.A.token,
    body: { after_file_ids: [await upload(vendors.A.token, photo([108, 142, 122]), 'cistern-after.png')], completion_note: 'Replaced the flush valve and the inlet washer. Tested ten flushes, no leak.' },
  });
  await call('POST', `/maintenance/${flush.id}/verify`, { token: manager, body: { rating: 5, note: 'Checked on site. Working.' } });
  await call('POST', `/maintenance/${flush.id}/close`, { token: manager, body: { actual_cost_amount: 1800 * RUPEE, vendor_invoice_no: 'APX/2026/0418' } });
  await call('POST', `/work-orders/${flushOrder.id}/record-payment`, { token: manager, body: { amount: 1800 * RUPEE, mode: 'UPI', reference: 'UPI 6204418831' } });
  step('Seven open maintenance requests (three waiting for the owner) and one closed job');

  // Run the daily rent job once now, so invoices past their grace period already show as overdue.
  await call('POST', '/admin/jobs/rent-cycle', { token: owner, body: {} });

  const dashboard = await call('GET', '/dashboards/owner', { token: owner });
  const money = (paise) => `Rs ${(paise / RUPEE).toLocaleString('en-IN')}`;
  console.log(`
Done. The owner's dashboard now shows:
  Properties ${dashboard.properties_count}, units ${dashboard.units_count} (${dashboard.occupied_units_count} occupied)
  Rent this month: billed ${money(dashboard.rent_billed_amount)}, collected ${money(dashboard.rent_collected_amount)}, pending ${money(dashboard.rent_pending_amount)}
  Maintenance: ${dashboard.open_maintenance_count} open, ${dashboard.pending_approvals_count} waiting for approval

Sign in on the web app with one of the demo accounts listed on the sign-in page.`);
}

main().catch((error) => {
  console.error(`\nSeed stopped: ${error.message}`);
  process.exitCode = 1;
});
