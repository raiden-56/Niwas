/**
 * The read-only demo.
 *
 * A build made with NEXT_PUBLIC_DEMO_MODE=1 is published as plain files, with no API server and no
 * database behind it. Every API call is answered here instead, from answers recorded from a real,
 * seeded installation by `scripts/demo/capture.cjs`. Reading works as it does in the real app;
 * anything that would change data is refused with a plain explanation.
 *
 * In a normal build DEMO is the constant `false` and none of this is ever called.
 */

export const DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === '1';

/** The folder the site is served from, for example "/Niwas". Empty when it is served from the root. */
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

/** When the sample data was recorded. The demo's clock stands still at this moment (see lib/clock). */
export const DEMO_NOW = Date.parse(process.env.NEXT_PUBLIC_DEMO_NOW ?? '') || 0;

/** The one-time code the demo's sign-in accepts. It is not a secret: there is nothing to protect. */
const DEMO_CODE = '000000';
const ACCOUNT_KEY = 'niwas-demo-account';

interface AccountList {
  accounts: { key: string; phone: string }[];
  /** The recorded answer of GET /dev/demo-accounts. */
  response: unknown;
}

interface AccountIndex {
  /** The recorded answer of POST /auth/login, with the tokens taken out. */
  session: unknown;
  /** Request (path plus sorted query) to the name of the file holding its answer. */
  requests: Record<string, string>;
}

type Row = Record<string, unknown>;

// -------------------------------------------------------------------------------------------------
// Recorded files
// -------------------------------------------------------------------------------------------------

const files = new Map<string, Promise<unknown>>();

function load<T>(file: string): Promise<T> {
  let pending = files.get(file);
  if (!pending) {
    pending = fetch(`${BASE_PATH}/demo/${file}`).then(async (response) => {
      if (!response.ok) throw new Error(`Demo file ${file} answered ${response.status}`);
      // Links to recorded photos are stored relative to the site; this is where they get its folder.
      return JSON.parse((await response.text()).replace(/__DEMO_BASE__/g, BASE_PATH)) as unknown;
    });
    pending.catch(() => files.delete(file));
    files.set(file, pending);
  }
  return pending as Promise<T>;
}

// -------------------------------------------------------------------------------------------------
// Which sample account is signed in
// -------------------------------------------------------------------------------------------------

function currentAccount(): string | null {
  try {
    return window.localStorage.getItem(ACCOUNT_KEY);
  } catch {
    return null;
  }
}

function setCurrentAccount(key: string | null) {
  try {
    if (key) window.localStorage.setItem(ACCOUNT_KEY, key);
    else window.localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Storage is blocked: the sign-in lasts until the page is reloaded.
  }
}

// -------------------------------------------------------------------------------------------------
// Answers
// -------------------------------------------------------------------------------------------------

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

function problem(status: number, code: string, detail: string): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title: detail, status, code, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}

const READ_ONLY = 'This is a read-only demo with sample data, so nothing is saved. Run the app with its own server to make changes.';

function digits(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

function requestKey(path: string, query: URLSearchParams | undefined): string {
  if (!query) return path;
  const pairs = [...query.entries()].sort(([a, x], [b, y]) => (a === b ? x.localeCompare(y) : a.localeCompare(b)));
  const text = new URLSearchParams(pairs).toString();
  return text ? `${path}?${text}` : path;
}

/** Paging and ordering are not filters: a recorded list is already complete and in order. */
const NOT_FILTERS = new Set(['limit', 'cursor', 'sort', 'order']);

/**
 * Narrows a recorded, unfiltered list to a filter choice that was not recorded itself. A filter
 * that names a field of the rows keeps the rows with that value; `q` searches every text field.
 */
function narrow(rows: Row[], query: URLSearchParams): Row[] {
  let result = rows;
  for (const [name, value] of query) {
    if (NOT_FILTERS.has(name)) continue;
    if (name === 'q' || name === 'search') {
      const needle = value.trim().toLowerCase();
      result = result.filter((row) => Object.values(row).some((field) => typeof field === 'string' && field.toLowerCase().includes(needle)));
      continue;
    }
    const wanted = value.split(',');
    result = result.filter((row) => !(name in row) || wanted.includes(String(row[name])));
  }
  return result;
}

// Notifications marked as read stay read until the page is reloaded.
const readNotifications = new Set<string>();
let allNotificationsRead = false;

function withReadMarks(body: unknown, query: URLSearchParams | undefined): unknown {
  const list = body as { data?: Row[]; unread_count?: number };
  if (!Array.isArray(list?.data) || (!allNotificationsRead && readNotifications.size === 0)) return body;
  const isRead = (row: Row) => allNotificationsRead || readNotifications.has(String(row.id));
  const newlyRead = list.data.filter((row) => !row.read_at && isRead(row)).length;
  const data =
    query?.get('unread') === 'true'
      ? list.data.filter((row) => !isRead(row))
      : list.data.map((row) => (!row.read_at && isRead(row) ? { ...row, read_at: new Date(DEMO_NOW || Date.now()).toISOString() } : row));
  const unread = allNotificationsRead ? 0 : Math.max(0, (list.unread_count ?? 0) - newlyRead);
  return { ...list, data, ...(typeof list.unread_count === 'number' ? { unread_count: unread } : {}) };
}

async function read(path: string, query: URLSearchParams | undefined): Promise<Response> {
  if (path === '/dev/demo-accounts') return json((await load<AccountList>('accounts.json')).response);

  const account = currentAccount();
  if (!account) return problem(401, 'UNAUTHENTICATED', 'Your session has ended. Sign in again.');
  const index = await load<AccountIndex>(`${account}/index.json`);

  const finish = (body: unknown) => json(path === '/notifications' ? withReadMarks(body, query) : body);

  const exact = index.requests[requestKey(path, query)];
  if (exact) return finish(await load(`data/${exact}.json`));

  // Not recorded with these filters: answer from the unfiltered list, narrowed here.
  const whole = index.requests[path];
  if (whole && query) {
    const body = await load<{ data?: unknown }>(`data/${whole}.json`);
    if (Array.isArray(body.data)) return finish({ ...body, data: narrow(body.data as Row[], query), next_cursor: null });
    return finish(body);
  }
  return problem(404, 'NOT_FOUND', 'This record is not part of the demo data.');
}

async function write(path: string, body: unknown): Promise<Response> {
  const fields = (body ?? {}) as Record<string, unknown>;

  if (path === '/auth/otp') {
    const { accounts } = await load<AccountList>('accounts.json');
    const phone = digits(fields.phone);
    const match = phone.length >= 10 ? accounts.find((account) => digits(account.phone).endsWith(phone.slice(-10))) : undefined;
    if (!match) return problem(422, 'DEMO_ACCOUNTS_ONLY', 'This demo signs in with the sample accounts only. Choose one from the list below.');
    return json({ data: { challenge_id: `demo:${match.key}`, expires_in: 300, dev_otp: DEMO_CODE } });
  }

  if (path === '/auth/login') {
    const key = typeof fields.challenge_id === 'string' && fields.challenge_id.startsWith('demo:') ? fields.challenge_id.slice(5) : '';
    const { accounts } = await load<AccountList>('accounts.json');
    if (!accounts.some((account) => account.key === key)) return problem(422, 'OTP_EXPIRED', 'That code has expired. Ask for a new one.');
    if (fields.otp !== DEMO_CODE) return problem(422, 'OTP_INVALID', 'That code is not right. Use the demo code shown under the field.');
    const index = await load<AccountIndex>(`${key}/index.json`);
    setCurrentAccount(key);
    return json(index.session);
  }

  if (path === '/auth/refresh') {
    const key = currentAccount();
    if (!key) return problem(401, 'UNAUTHENTICATED', 'Your session has ended. Sign in again.');
    try {
      return json((await load<AccountIndex>(`${key}/index.json`)).session);
    } catch {
      setCurrentAccount(null);
      return problem(401, 'UNAUTHENTICATED', 'Your session has ended. Sign in again.');
    }
  }

  if (path === '/auth/logout') {
    setCurrentAccount(null);
    readNotifications.clear();
    allNotificationsRead = false;
    return noContent();
  }

  if (path === '/notifications/read-all') {
    allNotificationsRead = true;
    return noContent();
  }
  const marked = /^\/notifications\/([^/]+)\/read$/.exec(path);
  if (marked) {
    readNotifications.add(decodeURIComponent(marked[1]!));
    return noContent();
  }

  return problem(403, 'DEMO_READ_ONLY', READ_ONLY);
}

/**
 * Stands in for `fetch` against the API. `path` is the part after /api/v1. The answer has the same
 * shape the API would give, so the callers' own handling of success and failure applies unchanged.
 */
export async function demoFetch(method: string, path: string, query?: URLSearchParams, body?: unknown): Promise<Response> {
  try {
    return method === 'GET' ? await read(path, query) : await write(path, body);
  } catch {
    return problem(503, 'SERVER_UNAVAILABLE', 'The demo data could not be loaded. Check your connection and reload the page.');
  }
}
