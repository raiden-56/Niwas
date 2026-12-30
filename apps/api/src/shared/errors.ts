export interface FieldError {
  field: string;
  code: string;
  message: string;
}

/**
 * The one error type services throw. The HTTP layer turns it into an RFC 9457 problem response
 * with a stable machine-readable `code`.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
    readonly errors?: FieldError[],
  ) {
    super(detail ?? code);
    this.name = 'AppError';
  }

  static unauthenticated(detail = 'Sign in to continue.') {
    return new AppError(401, 'UNAUTHENTICATED', detail);
  }
  /** Authenticated, the record is visible, but the caller may not perform this write. */
  static forbidden(detail = 'You are not allowed to do this.') {
    return new AppError(403, 'FORBIDDEN', detail);
  }
  /** Also used for records outside the caller's scope, so existence is never disclosed. */
  static notFound(what = 'Resource') {
    return new AppError(404, 'NOT_FOUND', `${what} not found.`);
  }
  static conflict(code: string, detail: string) {
    return new AppError(409, code, detail);
  }
  static invalidTransition(resource: string, from: string, action: string) {
    return new AppError(409, `${resource}_INVALID_TRANSITION`, `Cannot ${action} while the status is ${from}.`);
  }
  static versionConflict() {
    return new AppError(412, 'VERSION_CONFLICT', 'The record changed since you loaded it. Reload and try again.');
  }
  static unprocessable(code: string, detail: string, errors?: FieldError[]) {
    return new AppError(422, code, detail, errors);
  }
  static rateLimited(detail = 'Too many requests. Try again later.') {
    return new AppError(429, 'RATE_LIMITED', detail);
  }
}
