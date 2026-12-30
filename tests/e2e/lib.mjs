// Helpers for the end-to-end tests. They talk to a running API over HTTP, the way a client does.
// The API must run in development mode with DEV_EXPOSE_OTP=true (the default from `npm run setup`).
import { randomInt, randomUUID } from 'node:crypto';

export const BASE = process.env.API_URL ?? 'http://127.0.0.1:4000/api/v1';

/** A phone number from a block that is not issued to subscribers, unique per call. */
export function testPhone() {
  return `+9190001${String(randomInt(0, 100000)).padStart(5, '0')}`;
}

/** Calls the API. Returns { status, body, headers, cookie } and never throws on an HTTP error. */
export async function api(method, path, { token, body, headers = {}, cookie, raw } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (cookie) init.headers.Cookie = cookie;
  if (raw !== undefined) {
    init.body = raw;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const url = path.startsWith('http') ? path : path.startsWith('/api/') ? new URL(path, BASE).toString() : `${BASE}${path}`;
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  const setCookie = res.headers.getSetCookie?.() ?? [];
  const refresh = setCookie.find((c) => c.startsWith('pm_rt='));
  return { status: res.status, body: parsed, data: parsed?.data, headers: res.headers, cookie: refresh ? refresh.split(';')[0] : undefined, setCookie };
}

async function otp(phone) {
  const res = await api('POST', '/auth/otp', { body: { phone } });
  if (res.status !== 200 || !res.data?.dev_otp) {
    throw new Error(`Could not get a development OTP (status ${res.status}). Is the API running with DEV_EXPOSE_OTP=true?`);
  }
  return res.data;
}

/** Registers a new organization and returns its owner's session. */
export async function registerOrg(name = 'Test organization') {
  const phone = testPhone();
  const challenge = await otp(phone);
  const res = await api('POST', '/auth/register', {
    body: { challenge_id: challenge.challenge_id, otp: challenge.dev_otp, full_name: 'Test Owner', organization_name: name, organization_type: 'INDIVIDUAL_OWNER' },
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { phone, token: res.data.access_token, user: res.data.user, cookie: res.cookie };
}

/** Signs in an existing user by phone. */
export async function signIn(phone, organizationId) {
  const challenge = await otp(phone);
  const res = await api('POST', '/auth/login', { body: { challenge_id: challenge.challenge_id, otp: challenge.dev_otp, organization_id: organizationId } });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { phone, token: res.data.access_token, user: res.data.user, cookie: res.cookie };
}

/** Uploads bytes through the signed-URL flow and returns the file id. */
export async function upload(token, bytes, mimeType = 'image/png', purpose = 'MAINTENANCE', name = 'photo.png') {
  const target = await api('POST', '/files/upload-url', { token, body: { original_name: name, mime_type: mimeType, size_bytes: bytes.length, purpose } });
  if (target.status !== 200) throw new Error(`upload-url failed: ${target.status} ${JSON.stringify(target.body)}`);
  const put = await api('PUT', target.data.upload_url, { raw: bytes, headers: target.data.headers });
  if (put.status !== 204) throw new Error(`upload failed: ${put.status} ${JSON.stringify(put.body)}`);
  const done = await api('POST', `/files/${target.data.file_id}/complete`, { token });
  return { id: target.data.file_id, complete: done };
}

/** The smallest valid PNG: one transparent pixel. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export const idem = () => ({ 'Idempotency-Key': randomUUID() });
