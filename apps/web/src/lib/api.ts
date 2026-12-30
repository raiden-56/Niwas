import type { Problem } from '@pm/types';
import { DEMO, demoFetch } from './demo';
import { clearSession, getAccessToken, refreshSession } from './session';

/**
 * The one client every screen uses to talk to the API.
 *
 *  - Calls go to /api/v1 on this app's own origin (Next.js forwards them to the API server).
 *  - Success bodies are unwrapped: `get` returns `data`, `list` returns `{ items, nextCursor }`.
 *  - Failures throw an `ApiError` carrying the status, the stable `code`, the human `detail`
 *    and any per-field errors.
 *  - A 401 triggers one session refresh and one retry of the original request. If the refresh is
 *    refused the session is cleared, which sends the user to the sign-in page.
 *  - The read-only demo build has no server: there, requests are answered by `lib/demo`.
 */

export const API_BASE = '/api/v1';

export interface FieldError {
  field: string;
  code: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly fieldErrors: FieldError[];
  readonly requestId: string | null;

  constructor(init: { status: number; code: string; detail: string; fieldErrors?: FieldError[]; requestId?: string | null }) {
    super(init.detail);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.detail = init.detail;
    this.fieldErrors = init.fieldErrors ?? [];
    this.requestId = init.requestId ?? null;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }
}

export type QueryValue = string | number | boolean | null | undefined;
export type Query = Record<string, QueryValue>;

export interface RequestOptions {
  query?: Query;
  signal?: AbortSignal;
  /** Sent as `Idempotency-Key`. The same key and body replays the first response. */
  idempotencyKey?: string;
  /** Record version, sent as `If-Match: "<version>"`. A stale version is answered with 412. */
  ifMatch?: number;
}

export interface ListResult<T> {
  items: T[];
  nextCursor: string | null;
}

/** Fallback wording for errors that arrive without a usable `detail`. */
const DEFAULT_DETAIL: Record<string, string> = {
  NETWORK_ERROR: 'Could not reach the server. Check your connection and try again.',
  SERVER_UNAVAILABLE: 'The server is not responding at the moment. Try again shortly.',
  UNAUTHENTICATED: 'Your session has ended. Sign in again.',
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_FOUND: 'This record does not exist, or you do not have access to it.',
  VERSION_CONFLICT: 'Someone else changed this record while you were editing. Reload the page and try again.',
  IDEMPOTENCY_IN_PROGRESS: 'The first attempt is still being processed. Wait a moment before trying again.',
  RATE_LIMITED: 'Too many attempts. Wait a little and try again.',
  VALIDATION_FAILED: 'Some of the details are not valid. Check the marked fields.',
};

function buildQuery(query?: Query): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  return params;
}

function buildUrl(path: string, query?: Query): string {
  const text = buildQuery(query).toString();
  return text ? `${API_BASE}${path}?${text}` : `${API_BASE}${path}`;
}

async function toApiError(response: Response): Promise<ApiError> {
  let problem: Partial<Problem> | null = null;
  try {
    const type = response.headers.get('content-type') ?? '';
    if (type.includes('json')) problem = (await response.json()) as Partial<Problem>;
  } catch {
    problem = null;
  }
  if (problem && typeof problem.code === 'string') {
    return new ApiError({
      status: response.status,
      code: problem.code,
      detail: problem.detail || DEFAULT_DETAIL[problem.code] || problem.title || 'The request could not be completed.',
      fieldErrors: Array.isArray(problem.errors) ? problem.errors : [],
      requestId: problem.request_id ?? null,
    });
  }
  // Not a problem document: usually the proxy answering because the API server is down.
  const code = response.status >= 500 ? 'SERVER_UNAVAILABLE' : `HTTP_${response.status}`;
  return new ApiError({
    status: response.status,
    code,
    detail: DEFAULT_DETAIL[code] ?? `The request failed (${response.status}).`,
  });
}

/** Auth calls that must not trigger the refresh-and-retry path themselves. */
function isCredentialCall(path: string): boolean {
  return (
    path === '/auth/otp' || path === '/auth/login' || path === '/auth/register' || path === '/auth/refresh' || path === '/auth/logout'
  );
}

async function send(method: string, path: string, body: unknown, options: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = getAccessToken();
  if (token && !isCredentialCall(path)) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.ifMatch !== undefined) headers['If-Match'] = `"${options.ifMatch}"`;

  if (DEMO) return demoFetch(method, path, buildQuery(options.query), body);

  try {
    return await fetch(buildUrl(path, options.query), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError({ status: 0, code: 'NETWORK_ERROR', detail: DEFAULT_DETAIL.NETWORK_ERROR! });
  }
}

/** Sends a request and returns the parsed JSON body (or `undefined` for 204). */
async function requestJson(method: string, path: string, body: unknown, options: RequestOptions): Promise<unknown> {
  const tokenUsed = getAccessToken();
  let response = await send(method, path, body, options);

  if (response.status === 401 && !isCredentialCall(path)) {
    // Another request may already have refreshed while this one was in the air.
    const current = getAccessToken();
    let canRetry = current !== null && current !== tokenUsed;
    if (!canRetry) {
      const result = await refreshSession();
      if (result === 'ok') {
        canRetry = true;
      } else if (result === 'denied') {
        clearSession({ broadcast: true });
        throw await toApiError(response);
      } else {
        throw new ApiError({ status: 0, code: 'NETWORK_ERROR', detail: DEFAULT_DETAIL.NETWORK_ERROR! });
      }
    }
    if (canRetry) {
      response = await send(method, path, body, options);
      if (response.status === 401) {
        clearSession({ broadcast: true });
        throw await toApiError(response);
      }
    }
  }

  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return undefined;
  try {
    return await response.json();
  } catch {
    throw new ApiError({ status: response.status, code: 'BAD_RESPONSE', detail: 'The server sent a reply this app could not read.' });
  }
}

function unwrap<T>(body: unknown): T {
  return (body as { data: T } | undefined)?.data as T;
}

export const api = {
  /** GET one record: returns `data`. */
  async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return unwrap<T>(await requestJson('GET', path, undefined, options));
  },

  /** GET a list: returns the rows and the cursor for the next page, if there is one. */
  async list<T>(path: string, options: RequestOptions = {}): Promise<ListResult<T>> {
    const body = (await requestJson('GET', path, undefined, options)) as { data?: T[]; next_cursor?: string | null } | undefined;
    return { items: Array.isArray(body?.data) ? body.data : [], nextCursor: body?.next_cursor ?? null };
  },

  /** GET returning the whole envelope, for the few responses that carry more than `data`. */
  async getEnvelope<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return (await requestJson('GET', path, undefined, options)) as T;
  },

  /** POST: returns `data`, or `undefined` when the endpoint answers 204. */
  async post<T = void>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return unwrap<T>(await requestJson('POST', path, body, options));
  },

  async put<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    return unwrap<T>(await requestJson('PUT', path, body, options));
  },

  async del<T = void>(path: string, options: RequestOptions = {}): Promise<T> {
    return unwrap<T>(await requestJson('DELETE', path, undefined, options));
  },
};

/** True for the error thrown when a request is cancelled because its screen went away. */
export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** The sentence to show a person for any thrown value. API errors use the server's own `detail`. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.detail;
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Try again.';
}

/** Path segment for an id. Ids come from the API; encoding keeps them inside their segment. */
export function seg(id: string): string {
  return encodeURIComponent(id);
}
