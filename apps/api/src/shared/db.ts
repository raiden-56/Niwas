import { Injectable, OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';
import type { Pool as PgPool, PoolClient } from 'pg';
import { config } from '../config.js';

// bigint and numeric as numbers (amounts stay far below 2^53), dates as YYYY-MM-DD strings.
pg.types.setTypeParser(20, (value) => Number(value));
pg.types.setTypeParser(1700, (value) => Number(value));
pg.types.setTypeParser(1082, (value) => value);

/** Whose data a transaction may see. Row-level security filters on these two values. */
export interface Scope {
  orgId?: string | null;
  userId?: string | null;
}

/** A transaction handle. Always use parameters; never build SQL from input. */
export class Tx {
  constructor(
    private readonly client: PoolClient,
    readonly scope: Scope,
  ) {}

  async query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.client.query(sql, params as any[]);
    return result.rows as T[];
  }

  async one<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  /** Runs a statement and returns the number of rows it affected. */
  async exec(sql: string, params: unknown[] = []): Promise<number> {
    const result = await this.client.query(sql, params as any[]);
    return result.rowCount ?? 0;
  }
}

@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool: PgPool;

  constructor() {
    this.pool = new pg.Pool({ connectionString: config().databaseUrl, max: 10, idleTimeoutMillis: 30_000 });
  }

  /**
   * Runs `fn` in one transaction scoped to an organization and user.
   * With no organization in the scope, organization-owned tables return nothing.
   */
  async tx<T>(scope: Scope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.organization_id', $1, true), set_config('app.user_id', $2, true)",
        [scope.orgId ?? '', scope.userId ?? ''],
      );
      const result = await fn(new Tx(client, scope));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<boolean> {
    const result = await this.pool.query('SELECT 1 AS ok');
    return result.rows[0]?.ok === 1;
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
