import { Controller, Get, HttpCode, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit, Param, Post, Query } from '@nestjs/common';
import type { AuditLog, AuditVerification, Notification, NotificationList } from '@pm/types';
import { runsWorker } from '../../config.js';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db } from '../../shared/db.js';
import { list, one } from '../../shared/http.js';
import { auditHash, type DomainEvent } from '../../shared/kernel.js';
import { UuidPipe, parse, z, zUuid } from '../../shared/validation.js';

// ---------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------

const NotificationQuery = z.object({ unread: z.enum(['true', 'false']).optional() });

@Controller('notifications')
export class NotificationController {
  constructor(private readonly db: Db) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { unread } = parse(NotificationQuery, query);
    const result = await this.db.tx(auth, async (tx) => {
      const data = await tx.query<Notification>(
        `SELECT id, category, title, body, entity_type, entity_id, priority, read_at, created_at
         FROM notifications WHERE user_id = $1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL)
         ORDER BY created_at DESC, id DESC LIMIT 100`,
        [auth.userId, unread === 'true'],
      );
      const count = await tx.one<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [auth.userId]);
      return { data, next_cursor: null, unread_count: count!.n } satisfies NotificationList;
    });
    return result;
  }

  @Post('read-all')
  @HttpCode(204)
  async readAll(@Auth() auth: AuthContext) {
    await this.db.tx(auth, (tx) => tx.exec('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [auth.userId]));
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    await this.db.tx(auth, (tx) => tx.exec('UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2', [id, auth.userId]));
  }
}

// ---------------------------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------------------------

const AuditQuery = z.object({
  resource_type: z.string().trim().max(40).optional(),
  resource_id: zUuid.optional(),
  action: z.string().trim().max(80).optional(),
});

@Controller('audit-logs')
@Roles('OWNER', 'ADMIN')
export class AuditController {
  constructor(private readonly db: Db) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parse(AuditQuery, query);
    const rows = await this.db.tx(auth, (tx) =>
      tx.query<AuditLog>(
        `SELECT a.id, a.actor_type, u.full_name AS actor_name, a.actor_role, a.action, a.resource_type, a.resource_id,
                a.resource_ref, a.old_value, a.new_value, a.reason, a.occurred_at
         FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE ($1::text IS NULL OR a.resource_type = $1) AND ($2::uuid IS NULL OR a.resource_id = $2)
           AND ($3::text IS NULL OR a.action = $3)
         ORDER BY a.occurred_at DESC, a.id DESC LIMIT 300`,
        [q.resource_type || null, q.resource_id ?? null, q.action || null],
      ),
    );
    return list(rows);
  }

  /** Walks the hash chain from its start and recomputes every link. */
  @Get('verify')
  async verify(@Auth() auth: AuthContext) {
    const result = await this.db.tx(auth, async (tx) => {
      const rows = await tx.query<any>(
        `SELECT id, organization_id, actor_type, actor_user_id, action, resource_type, resource_id, old_value, new_value,
                reason, occurred_at, prev_hash, row_hash
         FROM audit_logs WHERE organization_id = app_org()`,
      );
      const head = await tx.one<{ last_hash: string }>('SELECT last_hash FROM audit_chain_heads WHERE organization_id = app_org()');
      const byPrev = new Map<string, any>(rows.map((row) => [row.prev_hash ?? '', row]));
      const outcome: AuditVerification = { valid: true, checked: 0, broken_at: null };

      let previous = '';
      for (let row = byPrev.get(previous); row; row = byPrev.get(previous)) {
        const expected = auditHash(previous, {
          id: row.id,
          organization_id: row.organization_id,
          actor_type: row.actor_type,
          actor_user_id: row.actor_user_id,
          action: row.action,
          resource_type: row.resource_type,
          resource_id: row.resource_id,
          old_value: row.old_value,
          new_value: row.new_value,
          reason: row.reason,
          occurred_at: new Date(row.occurred_at).toISOString(),
        });
        if (expected !== row.row_hash) return { valid: false, checked: outcome.checked, broken_at: row.id };
        outcome.checked += 1;
        previous = row.row_hash;
        if (outcome.checked > rows.length) break;
      }
      // Every row must be on the chain, and the chain must end where the head says it does.
      if (outcome.checked !== rows.length || previous !== (head?.last_hash ?? '')) outcome.valid = false;
      return outcome;
    });
    return one(result);
  }
}

// ---------------------------------------------------------------------------------------------
// Outbox relay
// ---------------------------------------------------------------------------------------------

/**
 * Publishes committed domain events. In this build the only consumer is the external-channel
 * stand-in, which logs what would be sent by SMS, WhatsApp, e-mail or push. Each event is marked
 * published in the transaction that handled it, and `processed_events` keeps a consumer from
 * handling the same event twice.
 */
@Injectable()
export class OutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Outbox');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly db: Db) {}

  onModuleInit() {
    if (!runsWorker()) return;
    this.timer = setInterval(() => void this.tick(), 3000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const orgs = (await this.db.pool.query('SELECT platform_pending_outbox_org_ids() AS id')).rows.map((r) => r.id as string);
      for (const orgId of orgs) await this.drain(orgId);
    } catch (err) {
      this.logger.error('Outbox relay failed', (err as Error).stack);
    } finally {
      this.running = false;
    }
  }

  private async drain(orgId: string): Promise<void> {
    await this.db.tx({ orgId }, async (tx) => {
      const events = await tx.query<DomainEvent>(
        `SELECT id, organization_id, aggregate_type, aggregate_id, event_type, payload, occurred_at
         FROM outbox_events WHERE published_at IS NULL AND attempts < 10
         ORDER BY occurred_at, id LIMIT 100 FOR UPDATE SKIP LOCKED`,
      );
      for (const event of events) {
        const fresh = await tx.exec(
          `INSERT INTO processed_events (consumer, event_id) VALUES ('channels', $1) ON CONFLICT DO NOTHING`,
          [event.id],
        );
        if (fresh === 1 && event.event_type === 'notification.queued') {
          const payload = event.payload as { user_ids?: string[]; category?: string; title?: string };
          this.logger.log(`[channels:console] ${payload.category}: "${payload.title}" to ${payload.user_ids?.length ?? 0} recipient(s)`);
        }
        await tx.exec('UPDATE outbox_events SET published_at = now(), attempts = attempts + 1 WHERE id = $1', [event.id]);
      }
    });
  }
}

@Module({ controllers: [NotificationController, AuditController], providers: [OutboxRelay] })
export class PlatformModule {}
