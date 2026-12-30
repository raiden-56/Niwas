import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Auth, Roles, type AuthContext } from '../../shared/auth.js';
import { list, one } from '../../shared/http.js';
import { UuidPipe, parse } from '../../shared/validation.js';
import {
  ApproveBody,
  AssignBody,
  AttachmentBody,
  CloseBody,
  CommentBody,
  CreateMaintenanceBody,
  MaintenanceQuery,
  MaintenanceService,
  QuotationRequestBody,
  SubmitForApprovalBody,
  TriageBody,
  UpdateMaintenanceBody,
  VerifyBody,
} from './maintenance.service.js';
import { ReasonBody } from './ops.common.js';
import { CompleteBody, StartBody } from './work-order.service.js';

const STAFF = ['OWNER', 'ADMIN', 'PROPERTY_MANAGER'] as const;

/**
 * Maintenance requests. Roles are checked here; which requests a caller may reach (404 outside
 * their scope) and what they may do to them is decided in the service.
 * Creating a record answers 201; an action on an existing request answers 200.
 */
@Controller('maintenance')
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get()
  @Roles(...STAFF, 'TENANT')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    return list(await this.maintenance.list(auth, parse(MaintenanceQuery, query)));
  }

  @Post()
  @Roles(...STAFF, 'TENANT')
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return one(await this.maintenance.create(auth, parse(CreateMaintenanceBody, body)));
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.maintenance.get(auth, id));
  }

  @Put(':id')
  @Roles(...STAFF, 'TENANT')
  async update(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.update(auth, id, ifMatch, parse(UpdateMaintenanceBody, body)));
  }

  @Post(':id/triage')
  @HttpCode(200)
  @Roles(...STAFF)
  async triage(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.triage(auth, id, ifMatch, parse(TriageBody, body)));
  }

  @Post(':id/assign')
  @HttpCode(200)
  @Roles(...STAFF)
  async assign(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.assign(auth, id, ifMatch, parse(AssignBody, body)));
  }

  @Post(':id/quotation-request')
  @HttpCode(200)
  @Roles(...STAFF)
  async requestQuotations(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.requestQuotations(auth, id, ifMatch, parse(QuotationRequestBody, body)));
  }

  /** The comparison is for staff. Vendors never reach it, so one vendor cannot see another's quotation. */
  @Get(':id/quotations')
  @Roles(...STAFF)
  async comparison(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return one(await this.maintenance.comparison(auth, id));
  }

  @Post(':id/submit-for-approval')
  @HttpCode(200)
  @Roles(...STAFF)
  async submitForApproval(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.submitForApproval(auth, id, ifMatch, parse(SubmitForApprovalBody, body)));
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Roles(...STAFF)
  async approve(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.approve(auth, id, ifMatch, parse(ApproveBody, body)));
  }

  @Post(':id/reject')
  @HttpCode(200)
  @Roles('OWNER', 'ADMIN')
  async reject(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.reject(auth, id, ifMatch, parse(ReasonBody, body).reason));
  }

  @Post(':id/start')
  @HttpCode(200)
  @Roles(...STAFF)
  async start(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.start(auth, id, ifMatch, parse(StartBody, body).before_file_ids ?? []));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @Roles(...STAFF)
  async complete(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parse(CompleteBody, body);
    return one(await this.maintenance.complete(auth, id, ifMatch, input.after_file_ids ?? [], input.completion_note));
  }

  @Post(':id/hold')
  @HttpCode(200)
  @Roles(...STAFF)
  async hold(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.hold(auth, id, ifMatch, parse(ReasonBody, body).reason));
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Roles(...STAFF)
  async resume(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.resume(auth, id, ifMatch));
  }

  @Post(':id/verify')
  @HttpCode(200)
  @Roles(...STAFF, 'TENANT')
  async verify(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.verify(auth, id, ifMatch, parse(VerifyBody, body)));
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @Roles(...STAFF, 'TENANT')
  async reopen(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.reopen(auth, id, ifMatch, parse(ReasonBody, body).reason));
  }

  @Post(':id/close')
  @HttpCode(200)
  @Roles(...STAFF)
  async close(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.close(auth, id, ifMatch, parse(CloseBody, body)));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(...STAFF, 'TENANT')
  async cancel(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    return one(await this.maintenance.cancel(auth, id, ifMatch, parse(ReasonBody, body).reason));
  }

  @Get(':id/comments')
  async comments(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string) {
    return list(await this.maintenance.comments(auth, id));
  }

  @Post(':id/comments')
  async addComment(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.maintenance.addComment(auth, id, parse(CommentBody, body)));
  }

  @Post(':id/attachments')
  async addAttachment(@Auth() auth: AuthContext, @Param('id', UuidPipe) id: string, @Body() body: unknown) {
    return one(await this.maintenance.addAttachment(auth, id, parse(AttachmentBody, body)));
  }
}
