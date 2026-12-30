import { Module } from '@nestjs/common';
import { ExpenseController } from './expense.controller.js';
import { MaintenanceController } from './maintenance.controller.js';
import { MaintenanceService } from './maintenance.service.js';
import { OpsCore } from './ops.core.js';
import { JobsController, MaintenanceCycle } from './ops.jobs.js';
import { OpsReader } from './ops.reader.js';
import { QuotationService } from './quotation.service.js';
import { VendorController } from './vendor.controller.js';
import { QuotationController, WorkOrderController } from './work.controller.js';
import { WorkOrderService } from './work-order.service.js';

/**
 * Maintenance, vendors, quotations, work orders and expenses.
 *
 *   ops.common    state machines, shared bodies, quotation arithmetic
 *   ops.reader    who may see what: scoping, per-role views, allowed_actions
 *   ops.core      what every state change shares: transition check, history, audit, notifications
 *   *.service     the workflows (maintenance, quotations on the vendor side, work orders)
 *   ops.jobs      the scheduled maintenance cycle and its manual trigger
 */
@Module({
  controllers: [MaintenanceController, QuotationController, WorkOrderController, VendorController, ExpenseController, JobsController],
  providers: [OpsReader, OpsCore, WorkOrderService, QuotationService, MaintenanceService, MaintenanceCycle],
  exports: [],
})
export class OperationsModule {}
