import type { One, Paged } from '@pm/types';

/** Wraps a single record in the standard success envelope. */
export function one<T>(data: T): One<T> {
  return { data };
}

/** Wraps rows in the standard list envelope. Lists are not paged in this build. */
export function list<T>(data: T[]): Paged<T> {
  return { data, next_cursor: null };
}

/** Reads one cookie from a request without a cookie-parsing dependency. */
export function readCookie(req: { headers: Record<string, unknown> }, name: string): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return undefined;
}

/** Client details recorded with sessions and audit entries. */
export function clientMeta(req: any): { ip?: string; userAgent?: string; requestId?: string } {
  const agent = req.headers?.['user-agent'];
  return { ip: req.ip, userAgent: typeof agent === 'string' ? agent.slice(0, 300) : undefined, requestId: req.requestId };
}
