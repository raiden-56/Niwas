import { Global, Module } from '@nestjs/common';
import { Db } from './db.js';
import { Access, AuditService, Events, Members, Notifier } from './kernel.js';
import { RateLimiter } from './rate-limit.js';

/** Building blocks every module uses. Global, so modules do not need to import it. */
@Global()
@Module({
  providers: [Db, AuditService, Events, Notifier, Access, Members, RateLimiter],
  exports: [Db, AuditService, Events, Notifier, Access, Members, RateLimiter],
})
export class SharedModule {}
