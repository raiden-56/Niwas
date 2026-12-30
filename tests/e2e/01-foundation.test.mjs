// Sign-in, sessions, organization isolation, idempotency, files and the audit chain.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { PNG, api, registerOrg, signIn, testPhone, upload } from './lib.mjs';

const property = { name: 'Lakeview Residency', type: 'APARTMENT', address_line1: '12 Lake Road', city: 'Bengaluru', state_code: 'KA', postal_code: '560001' };

describe('foundation', () => {
  let a;
  let b;
  let propertyId;

  before(async () => {
    a = await registerOrg('Organization A');
    b = await registerOrg('Organization B');
  });

  it('answers the health check', async () => {
    const res = await api('GET', '/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.db, true);
  });

  it('rejects requests without a token', async () => {
    const res = await api('GET', '/properties');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'UNAUTHENTICATED');
    assert.match(res.headers.get('content-type'), /application\/problem\+json/);
  });

  it('returns the signed-in user', async () => {
    const res = await api('GET', '/me', { token: a.token });
    assert.equal(res.status, 200);
    assert.equal(res.data.role, 'OWNER');
    assert.equal(res.data.organization.name, 'Organization A');
  });

  it('never puts the refresh token in a body, and sets it as an httpOnly cookie', async () => {
    assert.ok(a.cookie?.startsWith('pm_rt='));
    const session = await signIn(a.phone);
    const cookieLine = (await api('POST', '/auth/refresh', { cookie: session.cookie })).setCookie.find((c) => c.startsWith('pm_rt='));
    assert.match(cookieLine, /HttpOnly/i);
    assert.match(cookieLine, /SameSite=Strict/i);
    assert.match(cookieLine, /Path=\/api\/v1\/auth/i);
    assert.equal(JSON.stringify(session.user).includes('pm_rt'), false);
  });

  it('refuses a wrong code and locks the challenge after five attempts', async () => {
    const challenge = (await api('POST', '/auth/otp', { body: { phone: a.phone } })).data;
    const wrong = challenge.dev_otp === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i += 1) {
      const res = await api('POST', '/auth/login', { body: { challenge_id: challenge.challenge_id, otp: wrong } });
      assert.equal(res.status, 401);
      assert.equal(res.body.code, 'OTP_INVALID');
    }
    const late = await api('POST', '/auth/login', { body: { challenge_id: challenge.challenge_id, otp: challenge.dev_otp } });
    assert.equal(late.status, 401, 'the right code must not work once the attempts are used up');
  });

  it('does not let a code be used twice', async () => {
    const challenge = (await api('POST', '/auth/otp', { body: { phone: a.phone } })).data;
    const body = { challenge_id: challenge.challenge_id, otp: challenge.dev_otp };
    assert.equal((await api('POST', '/auth/login', { body })).status, 200);
    assert.equal((await api('POST', '/auth/login', { body })).status, 401);
  });

  it('answers the same way for a phone number with no account', async () => {
    const res = await api('POST', '/auth/otp', { body: { phone: testPhone() } });
    assert.equal(res.status, 200);
    const login = await api('POST', '/auth/login', { body: { challenge_id: res.data.challenge_id, otp: res.data.dev_otp } });
    assert.equal(login.status, 401);
    assert.equal(login.body.code, 'ACCOUNT_NOT_FOUND');
  });

  it('validates input and reports each field', async () => {
    const res = await api('POST', '/properties', { token: a.token, body: { name: 'X', type: 'CASTLE', postal_code: '12' } });
    assert.equal(res.status, 422);
    assert.equal(res.body.code, 'VALIDATION_FAILED');
    const fields = res.body.errors.map((e) => e.field);
    for (const field of ['name', 'type', 'postal_code', 'city']) assert.ok(fields.includes(field), `missing error for ${field}`);
  });

  it('creates a property and a unit', async () => {
    const created = await api('POST', '/properties', { token: a.token, body: property });
    assert.equal(created.status, 201);
    assert.match(created.data.reference_no, /^PR-\d{6}$/);
    assert.equal(created.data.status, 'DRAFT');
    propertyId = created.data.id;

    const active = await api('PUT', `/properties/${propertyId}`, { token: a.token, body: { status: 'ACTIVE' } });
    assert.equal(active.data.status, 'ACTIVE');

    const unit = await api('POST', `/properties/${propertyId}/units`, { token: a.token, body: { unit_number: 'A-101', type: '2BHK', expected_rent_amount: 2500000 } });
    assert.equal(unit.status, 201);
    assert.equal(unit.data.occupancy_status, 'VACANT');

    const duplicate = await api('POST', `/properties/${propertyId}/units`, { token: a.token, body: { unit_number: 'A-101', type: '2BHK' } });
    assert.equal(duplicate.status, 409);
  });

  it('refuses an invalid property status change', async () => {
    const res = await api('PUT', `/properties/${propertyId}`, { token: a.token, body: { status: 'ARCHIVED' } });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'PROPERTY_INVALID_TRANSITION');
  });

  it('detects a stale version', async () => {
    const res = await api('PUT', `/properties/${propertyId}`, { token: a.token, body: { name: 'Renamed' }, headers: { 'If-Match': '"1"' } });
    assert.equal(res.status, 412);
    assert.equal(res.body.code, 'VERSION_CONFLICT');
  });

  it('hides one organization\'s data from another', async () => {
    assert.equal((await api('GET', `/properties/${propertyId}`, { token: b.token })).status, 404);
    assert.equal((await api('PUT', `/properties/${propertyId}`, { token: b.token, body: { name: 'Taken over' } })).status, 404);
    assert.equal((await api('POST', `/properties/${propertyId}/units`, { token: b.token, body: { unit_number: 'X', type: 'ROOM' } })).status, 404);
    assert.deepEqual((await api('GET', '/properties', { token: b.token })).data, []);
    assert.equal((await api('GET', '/audit-logs', { token: b.token })).data.some((row) => row.resource_id === propertyId), false);
  });

  it('limits a property manager to assigned properties', async () => {
    const managerPhone = testPhone();
    const invited = await api('POST', '/invitations', { token: a.token, body: { full_name: 'Test Manager', phone: managerPhone, role: 'PROPERTY_MANAGER' } });
    assert.equal(invited.status, 201);
    const manager = await signIn(managerPhone);
    assert.equal(manager.user.role, 'PROPERTY_MANAGER');
    assert.deepEqual((await api('GET', '/properties', { token: manager.token })).data, []);
    assert.equal((await api('GET', `/properties/${propertyId}`, { token: manager.token })).status, 404);
    assert.equal((await api('POST', '/properties', { token: manager.token, body: property })).status, 403);

    const assigned = await api('POST', `/properties/${propertyId}/assignments`, { token: a.token, body: { manager_user_id: manager.user.id, role: 'PRIMARY' } });
    assert.equal(assigned.status, 201);
    assert.equal((await api('GET', `/properties/${propertyId}`, { token: manager.token })).status, 200);
    assert.equal((await api('PUT', '/organization', { token: manager.token, body: { name: 'Mine now' } })).status, 403);
  });

  it('rotates refresh tokens and revokes the family when an old one is replayed', async () => {
    const session = await signIn(a.phone);
    const first = await api('POST', '/auth/refresh', { cookie: session.cookie });
    assert.equal(first.status, 200);
    assert.notEqual(first.cookie, session.cookie);

    // Within the leeway a repeat is tolerated (two tabs refreshing at once).
    assert.equal((await api('POST', '/auth/refresh', { cookie: session.cookie })).status, 200);

    // After the leeway the old token counts as stolen: everything from that sign-in is revoked.
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    assert.equal((await api('POST', '/auth/refresh', { cookie: session.cookie })).status, 401);
    assert.equal((await api('POST', '/auth/refresh', { cookie: first.cookie })).status, 401);
  });

  it('replays an idempotent request instead of repeating it', async () => {
    const headers = { 'Idempotency-Key': randomUUID() };
    const body = { ...property, name: 'Idempotent Court' };
    const first = await api('POST', '/properties', { token: a.token, body, headers });
    const second = await api('POST', '/properties', { token: a.token, body, headers });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.data.id, first.data.id);
    assert.equal(second.headers.get('idempotent-replayed'), 'true');
    const all = (await api('GET', '/properties', { token: a.token, headers: {} })).data.filter((p) => p.name === 'Idempotent Court');
    assert.equal(all.length, 1);

    const different = await api('POST', '/properties', { token: a.token, body: { ...body, name: 'Something else' }, headers });
    assert.equal(different.status, 422);
    assert.equal(different.body.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('accepts a real image and rejects a disguised file', async () => {
    const good = await upload(a.token, PNG);
    assert.equal(good.complete.status, 200);
    assert.equal(good.complete.data.status, 'CLEAN');

    const url = await api('GET', `/files/${good.id}/download-url`, { token: a.token });
    assert.equal(url.status, 200);
    const bytes = await fetch(new URL(url.data.url, 'http://127.0.0.1:4000'));
    assert.equal(bytes.status, 200);
    assert.equal(bytes.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await bytes.arrayBuffer()).equals(PNG), true);

    const fake = await upload(a.token, Buffer.from('<script>alert(1)</script>'), 'image/png');
    assert.equal(fake.complete.status, 422);
    assert.equal(fake.complete.body.code, 'FILE_NOT_CLEAN');
    assert.equal((await api('GET', `/files/${fake.id}/download-url`, { token: a.token })).status, 404);

    assert.equal((await api('GET', `/files/${good.id}/download-url`, { token: b.token })).status, 404, 'another organization cannot reach the file');
    assert.equal((await fetch(new URL(url.data.url.replace(/token=\d+/, 'token=9999999999'), 'http://127.0.0.1:4000'))).status, 404, 'a tampered link is refused');

    const exe = await api('POST', '/files/upload-url', { token: a.token, body: { original_name: 'run.exe', mime_type: 'application/x-msdownload', size_bytes: 10, purpose: 'OTHER' } });
    assert.equal(exe.status, 422);
    assert.equal(exe.body.code, 'FILE_TYPE_NOT_ALLOWED');
  });

  it('keeps a verifiable audit trail', async () => {
    const logs = await api('GET', `/audit-logs?resource_id=${propertyId}`, { token: a.token });
    assert.ok(logs.data.some((row) => row.action === 'property.created'));
    assert.ok(logs.data.some((row) => row.action === 'property.status_changed'));
    const verify = await api('GET', '/audit-logs/verify', { token: a.token });
    assert.equal(verify.data.valid, true);
    assert.ok(verify.data.checked >= 4);
  });
});
