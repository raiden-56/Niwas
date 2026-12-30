import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, from, of, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { Db } from './db.js';
import { AppError } from './errors.js';
import { canonicalJson, sha256 } from './ids.js';

const REQUIRED_KEY = 'pm:idempotency-required';

/** Marks a route that must be called with an Idempotency-Key header. */
export const RequireIdempotencyKey = () => SetMetadata(REQUIRED_KEY, true);

/**
 * Makes authenticated POST requests safe to retry. The first request with a key runs and its
 * response is stored; a repeat with the same key and body gets that stored response back without
 * running again; the same key with a different body is refused.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly db: Db,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    const res = ctx.switchToHttp().getResponse();
    const required = this.reflector.getAllAndOverride<boolean>(REQUIRED_KEY, [ctx.getHandler(), ctx.getClass()]);
    const key = req.headers['idempotency-key'];

    if (req.method !== 'POST' || !req.auth) return next.handle();
    if (key === undefined) {
      if (required) throw AppError.unprocessable('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with this request.');
      return next.handle();
    }
    if (typeof key !== 'string' || !/^[\w-]{8,128}$/.test(key)) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'Idempotency-Key must be 8 to 128 letters, digits, dashes or underscores.');
    }

    const userId: string = req.auth.userId;
    const endpoint = `${req.method} ${req.route?.path ?? req.path}`;
    const requestHash = sha256(canonicalJson({ org: req.auth.orgId, params: req.params ?? {}, body: req.body ?? {} }));

    return from(this.claim(userId, endpoint, key, requestHash)).pipe(
      mergeMap((stored) => {
        if (stored) {
          res.setHeader('Idempotent-Replayed', 'true');
          res.status(stored.status);
          return of(stored.body);
        }
        return next.handle().pipe(
          mergeMap(async (body) => {
            await this.db.pool.query(
              `UPDATE idempotency_keys SET response_status = $4, response_body = $5
               WHERE user_id = $1 AND endpoint = $2 AND key = $3`,
              [userId, endpoint, key, res.statusCode, JSON.stringify(body ?? null)],
            );
            return body;
          }),
          catchError((err) =>
            // A failed request is not remembered: the client may fix the cause and retry with the same key.
            from(
              this.db.pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND endpoint = $2 AND key = $3 AND response_status IS NULL', [
                userId,
                endpoint,
                key,
              ]),
            ).pipe(mergeMap(() => throwError(() => err))),
          ),
        );
      }),
    );
  }

  /** Returns the stored response for a repeat, or null when this request should run. */
  private async claim(userId: string, endpoint: string, key: string, requestHash: string): Promise<{ status: number; body: unknown } | null> {
    const inserted = await this.db.pool.query(
      `INSERT INTO idempotency_keys (user_id, endpoint, key, request_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '24 hours')
       ON CONFLICT (user_id, endpoint, key) DO NOTHING`,
      [userId, endpoint, key, requestHash],
    );
    if (inserted.rowCount === 1) return null;

    const existing = (
      await this.db.pool.query(
        'SELECT request_hash, response_status, response_body, expires_at < now() AS expired FROM idempotency_keys WHERE user_id = $1 AND endpoint = $2 AND key = $3',
        [userId, endpoint, key],
      )
    ).rows[0];
    if (!existing || existing.expired) {
      await this.db.pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND endpoint = $2 AND key = $3', [userId, endpoint, key]);
      return this.claim(userId, endpoint, key, requestHash);
    }
    if (existing.request_hash !== requestHash) {
      throw AppError.unprocessable('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request.');
    }
    if (existing.response_status === null) {
      throw AppError.conflict('IDEMPOTENCY_IN_PROGRESS', 'The first request with this Idempotency-Key is still running.');
    }
    return { status: existing.response_status, body: existing.response_body };
  }
}
