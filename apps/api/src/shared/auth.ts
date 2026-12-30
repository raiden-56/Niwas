import { CanActivate, ExecutionContext, Injectable, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import jwt from 'jsonwebtoken';
import type { Role } from '@pm/types';
import { config } from '../config.js';
import { AppError } from './errors.js';
import { UUID_PATTERN, uuidv7 } from './ids.js';

/** Who is calling, taken from a verified access token. Never built from request bodies. */
export interface AuthContext {
  userId: string;
  orgId: string;
  role: Role;
  sessionId: string;
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export const JWT_ISSUER = 'pm-api';
const PUBLIC_KEY = 'pm:public';
const ROLES_KEY = 'pm:roles';

/** Marks a route that needs no access token (sign-in, webhooks, signed file URLs). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/** Restricts a route, or a whole controller, to the listed roles. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

/** Injects the caller's AuthContext into a controller method. */
export const Auth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  return ctx.switchToHttp().getRequest().auth;
});

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const http = ctx.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    const supplied = req.headers['x-request-id'];
    req.requestId = typeof supplied === 'string' && /^[\w-]{8,64}$/.test(supplied) ? supplied : uuidv7();
    res.setHeader('X-Request-Id', req.requestId);

    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw AppError.unauthenticated();
    let claims: any;
    try {
      claims = jwt.verify(header.slice(7), config().jwtSecret, { algorithms: ['HS256'], issuer: JWT_ISSUER });
    } catch {
      throw AppError.unauthenticated('Your session has expired. Sign in again.');
    }
    if (!UUID_PATTERN.test(claims.sub ?? '') || !UUID_PATTERN.test(claims.org ?? '') || !claims.role) {
      throw AppError.unauthenticated();
    }

    const auth: AuthContext = {
      userId: claims.sub,
      orgId: claims.org,
      role: claims.role,
      sessionId: claims.sid,
      ip: req.ip,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 300) : undefined,
      requestId: req.requestId,
    };
    req.auth = auth;

    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
    if (roles && !roles.includes(auth.role)) throw AppError.forbidden();
    return true;
  }
}
