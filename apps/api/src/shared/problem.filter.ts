import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { AppError, FieldError } from './errors.js';

const HTTP_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
};

/** Database errors that mean the client asked for something impossible, not that the server broke. */
const PG_ERRORS: Record<string, { status: number; code: string; detail: string }> = {
  '23505': { status: 409, code: 'CONFLICT', detail: 'A record with these values already exists.' },
  '23P01': { status: 409, code: 'OVERLAP', detail: 'This overlaps an existing record.' },
  '23503': { status: 409, code: 'REFERENCE_CONFLICT', detail: 'A referenced record does not exist or is still in use.' },
  '23514': { status: 422, code: 'CONSTRAINT_VIOLATED', detail: 'A value is outside the allowed range.' },
  '23502': { status: 422, code: 'CONSTRAINT_VIOLATED', detail: 'A required value is missing.' },
  '22P02': { status: 404, code: 'NOT_FOUND', detail: 'Resource not found.' },
};

/** Turns every error into an RFC 9457 problem document. Internal details never reach the client. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    let status = 500;
    let code = 'INTERNAL_ERROR';
    let detail: string | undefined = 'Something went wrong on our side.';
    let errors: FieldError[] | undefined;

    const pgCode = (exception as any)?.code;
    if (exception instanceof AppError) {
      ({ status, code, detail, errors } = exception);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = HTTP_CODES[status] ?? 'HTTP_ERROR';
      detail = status < 500 ? exception.message : detail;
    } else if (typeof pgCode === 'string' && PG_ERRORS[pgCode]) {
      ({ status, code, detail } = PG_ERRORS[pgCode]);
    }

    if (status >= 500) {
      this.logger.error(`${req.method} ${req.originalUrl} [${req.requestId ?? '-'}]`, (exception as Error)?.stack ?? String(exception));
    }

    res
      .status(status)
      .type('application/problem+json')
      .send(
        JSON.stringify({
          type: `urn:pm:error:${code.toLowerCase()}`,
          title: code.replace(/_/g, ' ').toLowerCase(),
          status,
          code,
          detail,
          errors,
          request_id: req.requestId,
        }),
      );
  }
}
