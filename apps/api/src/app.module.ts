import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { FilesModule } from './modules/files/files.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { OperationsModule } from './modules/operations/operations.module.js';
import { OrganizationModule } from './modules/organization/organization.module.js';
import { PaymentModule } from './modules/payment/payment.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';
import { PropertyModule } from './modules/property/property.module.js';
import { RentModule } from './modules/rent/rent.module.js';
import { TenancyModule } from './modules/tenancy/lease.controller.js';
import { AuthGuard } from './shared/auth.js';
import { IdempotencyInterceptor } from './shared/idempotency.js';
import { ProblemFilter } from './shared/problem.filter.js';
import { SharedModule } from './shared/shared.module.js';

/**
 * One deployable, many modules. Every route is authenticated unless marked @Public(),
 * every POST honours Idempotency-Key, and every error leaves as a problem document.
 */
@Module({
  imports: [SharedModule, FilesModule, IdentityModule, OrganizationModule, PropertyModule, RentModule, TenancyModule, PaymentModule, DashboardModule, PlatformModule, OperationsModule],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: ProblemFilter },
  ],
})
export class AppModule {}
