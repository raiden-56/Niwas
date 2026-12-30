import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { Db } from '../../shared/db.js';
import { list, one } from '../../shared/http.js';
import { UuidPipe, parse, z } from '../../shared/validation.js';
import { ReasonBody, WORK_ORDER_STATUSES } from './ops.common.js';
import { OpsReader } from './ops.reader.js';
import { CreateQuotationBody, QuotationRequestQuery, QuotationService, UpdateQuotationBody } from './quotation.service.js';
import {
  AcceptBody,
  CompleteBody,
  ScheduleBody,
  StartBody,
  VariationBody,
  VariationDecisionBody,
  VendorPaymentBody,
  WorkOrderService,
} from './work-order.service.js';

const STAFF = ['OWNER', 'ADMIN', 'PROPERTY_MANAGER'] as const;
const WorkOrderQuery = z.object({ status: z.enum(WORK_ORDER_STATUSES).optional() });

/** The vendor's side of quotations, and the vendor dashboard. */
@Controller()
export class QuotationController {
  constructor(private readonly quotations: QuotationService) {}

  @Get('quotation-requests')
  @Roles('VENDOR')
  async listRequests(@Auth() auth: AuthContext, @Query() query: unknown) {
    return list(await this.quotations.listRequests(auth, parse(QuotationRequestQuery, query).status));
  }

  @Get('quotation-requests/:id')
  @Roles('VENDOR')
  async getRequest(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.quotations.getRequest(auth, id));
  }

  @Post('quotation-requests/:id/decline')
  @HttpCode(200)
  @Roles('VENDOR')
  async declineRequest(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.quotations.declineRequest(auth, id, parse(ReasonBody, body).reason));
  }

  @Post('quotations')
  @Roles('VENDOR')
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return one(await this.quotations.create(auth, parse(CreateQuotationBody, body)));
  }

  /** A vendor reads only their own quotation; staff read submitted ones for properties in their scope. */
  @Get('quotations/:id')
  @Roles('VENDOR', ...STAFF)
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.quotations.get(auth, id));
  }

  @Put('quotations/:id')
  @Roles('VENDOR')
  async update(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.quotations.update(auth, id, ifMatch, parse(UpdateQuotationBody, body)));
  }

  @Post('quotations/:id/submit')
  @HttpCode(200)
  @Roles('VENDOR')
  async submit(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return one(await this.quotations.submit(auth, id, ifMatch));
  }

  /** Creates a new DRAFT revision, so it answers 201. */
  @Post('quotations/:id/revise')
  @Roles('VENDOR')
  async revise(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.quotations.revise(auth, id));
  }

  @Post('quotations/:id/withdraw')
  @HttpCode(200)
  @Roles('VENDOR')
  async withdraw(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.quotations.withdraw(auth, id, ifMatch, parse(ReasonBody, body).reason));
  }

  @Get('dashboards/vendor')
  @Roles('VENDOR')
  async dashboard(@Auth() auth: AuthContext) {
    return one(await this.quotations.dashboard(auth));
  }
}

/** Work orders: the vendor answers and does the work; staff decide variations and record payments. */
@Controller('work-orders')
export class WorkOrderController {
  constructor(
    private readonly db: Db,
    private readonly reader: OpsReader,
    private readonly workOrders: WorkOrderService,
  ) {}

  @Get()
  @Roles('VENDOR', ...STAFF)
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { status } = parse(WorkOrderQuery, query);
    const rows = await this.db.tx(auth, async (tx) => {
      const viewer = await this.reader.viewer(tx, auth);
      return status ? this.reader.workOrders(tx, viewer, ['wo.status = $1'], [status]) : this.reader.workOrders(tx, viewer, [], []);
    });
    return list(rows);
  }

  @Get(':id')
  @Roles('VENDOR', ...STAFF)
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.db.tx(auth, async (tx) => this.reader.workOrder(tx, await this.reader.viewer(tx, auth), id)));
  }

  @Post(':id/accept')
  @HttpCode(200)
  @Roles('VENDOR')
  async accept(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.accept(auth, id, ifMatch, parse(AcceptBody, body)));
  }

  @Post(':id/decline')
  @HttpCode(200)
  @Roles('VENDOR')
  async decline(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.decline(auth, id, ifMatch, parse(ReasonBody, body).reason));
  }

  @Post(':id/schedule')
  @HttpCode(200)
  @Roles('VENDOR')
  async schedule(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.schedule(auth, id, ifMatch, parse(ScheduleBody, body)));
  }

  @Post(':id/start')
  @HttpCode(200)
  @Roles('VENDOR')
  async start(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.start(auth, id, ifMatch, parse(StartBody, body)));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @Roles('VENDOR')
  async complete(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.complete(auth, id, ifMatch, parse(CompleteBody, body)));
  }

  /** Creates a variation record, so it answers 201. */
  @Post(':id/variations')
  @Roles('VENDOR')
  async requestVariation(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.requestVariation(auth, id, ifMatch, parse(VariationBody, body)));
  }

  @Post(':id/variations/:variationId/approve')
  @HttpCode(200)
  @Roles(...STAFF)
  async approveVariation(
    @Auth() auth: AuthContext,
    @Param('id', UuidPipe) id: string,
    @Param('variationId', UuidPipe) variationId: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    return one(await this.workOrders.decideVariation(auth, id, variationId, ifMatch, true, parse(VariationDecisionBody, body).note));
  }

  @Post(':id/variations/:variationId/reject')
  @HttpCode(200)
  @Roles(...STAFF)
  async rejectVariation(
    @Auth() auth: AuthContext,
    @Param('id', UuidPipe) id: string,
    @Param('variationId', UuidPipe) variationId: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    return one(await this.workOrders.decideVariation(auth, id, variationId, ifMatch, false, parse(VariationDecisionBody, body).note));
  }

  @Post(':id/record-payment')
  @HttpCode(200)
  @Roles(...STAFF)
  async recordPayment(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.workOrders.recordPayment(auth, id, ifMatch, parse(VendorPaymentBody, body)));
  }
}
