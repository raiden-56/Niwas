import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import type { DemoAccount, Me, OrganizationType, OtpChallenge, Role, Session } from '@pm/types';
import { config } from '../../config.js';
import { DEMO_ACCOUNTS } from '../../demo.js';
import { JWT_ISSUER, type AuthContext } from '../../shared/auth.js';
import { Db, Tx } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { hmac, randomToken, safeEqual, sha256, uuidv7 } from '../../shared/ids.js';
import { AuditService, DEFAULT_SETTINGS } from '../../shared/kernel.js';
import { RateLimiter } from '../../shared/rate-limit.js';

const OTP_TTL_SECONDS = 300;
const OTP_MAX_ATTEMPTS = 5;
const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Two tabs refreshing at once is normal; a rotated token is still honoured for this long. */
const REFRESH_LEEWAY_SECONDS = 10;

export interface ClientMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}
export interface IssuedSession {
  session: Session;
  refreshToken: string;
}

@Injectable()
export class IdentityService {
  private readonly logger = new Logger('Identity');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
  ) {}

  // -- One-time codes ---------------------------------------------------------------------------

  async requestOtp(phone: string, meta: ClientMeta): Promise<OtpChallenge> {
    this.limiter.hit(`otp:ip:${meta.ip}`, perAddressLimit(), 60_000);
    this.limiter.hit(`otp:phone:${phone}`, 5, 60 * 60_000, 'Too many codes requested for this number. Try again in an hour.');

    const id = uuidv7();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.pool.query(
      `INSERT INTO otp_challenges (id, phone, purpose, code_hash, expires_at)
       VALUES ($1, $2, 'LOGIN', $3, now() + make_interval(secs => $4))`,
      [id, phone, this.otpHash(id, code), OTP_TTL_SECONDS],
    );
    // The SMS provider is a console adapter in this build. The code itself is never logged.
    this.logger.log(`One-time code issued for ${maskPhone(phone)} (challenge ${id})`);

    const challenge: OtpChallenge = { challenge_id: id, expires_in: OTP_TTL_SECONDS };
    if (config().devExposeOtp) challenge.dev_otp = code;
    return challenge;
  }

  private otpHash(challengeId: string, code: string): string {
    return hmac(config().otpPepper, `${challengeId}:${code}`);
  }

  /** Checks a code and counts the attempt. Returns the phone number the challenge was issued for. */
  private async checkOtp(challengeId: string, code: string, meta: ClientMeta): Promise<string> {
    this.limiter.hit(`otp-check:ip:${meta.ip}`, perAddressLimit(), 60_000);
    const invalid = () => new AppError(401, 'OTP_INVALID', 'The code is wrong or has expired. Request a new one.');

    // The attempt is counted and committed before the code is compared, so a wrong guess always costs one attempt.
    const row = (
      await this.db.pool.query(
        `UPDATE otp_challenges SET attempts = attempts + 1
         WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND attempts < $2
         RETURNING phone, code_hash`,
        [challengeId, OTP_MAX_ATTEMPTS],
      )
    ).rows[0];
    if (!row || !safeEqual(row.code_hash, this.otpHash(challengeId, code))) throw invalid();
    return row.phone;
  }

  /** Marks a challenge used. A second use of the same code fails here. */
  private async consumeOtp(tx: Tx, challengeId: string): Promise<void> {
    const used = await tx.exec('UPDATE otp_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL', [challengeId]);
    if (used !== 1) throw new AppError(401, 'OTP_INVALID', 'The code is wrong or has expired. Request a new one.');
  }

  // -- Register and sign in ---------------------------------------------------------------------

  async register(
    input: { challenge_id: string; otp: string; full_name: string; organization_name: string; organization_type: OrganizationType },
    meta: ClientMeta,
  ): Promise<IssuedSession> {
    const phone = await this.checkOtp(input.challenge_id, input.otp, meta);
    const orgId = uuidv7();

    const userId = await this.db.tx({ orgId }, async (tx) => {
      await this.consumeOtp(tx, input.challenge_id);
      let user = await tx.one<{ id: string; status: string }>('SELECT id, status FROM users WHERE phone = $1 AND deleted_at IS NULL', [phone]);
      if (user && user.status !== 'ACTIVE') throw AppError.forbidden('This account is not active.');
      if (!user) {
        user = { id: uuidv7(), status: 'ACTIVE' };
        await tx.exec('INSERT INTO users (id, full_name, phone, phone_verified_at) VALUES ($1, $2, $3, now())', [user.id, input.full_name, phone]);
      }
      await tx.exec(
        `INSERT INTO organizations (id, name, type, settings, account_owner_user_id) VALUES ($1, $2, $3, $4, $5)`,
        [orgId, input.organization_name, input.organization_type, JSON.stringify(DEFAULT_SETTINGS), user.id],
      );
      await tx.exec(
        `INSERT INTO user_roles (id, organization_id, user_id, role, status, joined_at) VALUES ($1, $2, $3, 'OWNER', 'ACTIVE', now())`,
        [uuidv7(), orgId, user.id],
      );
      await this.audit.record(
        tx,
        { userId: user.id, orgId, role: 'OWNER', sessionId: '', ...meta },
        {
          action: 'organization.created',
          resourceType: 'ORGANIZATION',
          resourceId: orgId,
          resourceRef: input.organization_name,
          newValue: { name: input.organization_name, type: input.organization_type },
        },
      );
      return user.id;
    });
    return this.issueSession(userId, orgId, 'OWNER', meta);
  }

  async login(input: { challenge_id: string; otp: string; organization_id?: string }, meta: ClientMeta): Promise<IssuedSession> {
    const phone = await this.checkOtp(input.challenge_id, input.otp, meta);
    const user = (await this.db.pool.query('SELECT id, status FROM users WHERE phone = $1 AND deleted_at IS NULL', [phone])).rows[0];
    if (!user) throw new AppError(401, 'ACCOUNT_NOT_FOUND', 'No account uses this phone number yet.');
    if (user.status !== 'ACTIVE') throw AppError.forbidden('This account is not active.');

    const memberships = await this.memberships(user.id);
    if (memberships.length === 0) throw AppError.forbidden('This account does not belong to an active organization.');

    let chosen = memberships[0];
    if (input.organization_id) {
      const match = memberships.find((m) => m.organization_id === input.organization_id);
      if (!match) throw AppError.notFound('Organization');
      chosen = match;
    } else if (memberships.length > 1) {
      // The code stays usable (within its attempt and time limits) so the client can retry with a choice.
      throw new AppError(409, 'ORGANIZATION_REQUIRED', 'Choose which organization to sign in to.',
        memberships.map((m) => ({ field: m.organization_id, code: m.role, message: m.organization_name })));
    }

    await this.db.tx({ userId: user.id }, async (tx) => {
      await this.consumeOtp(tx, input.challenge_id);
      await tx.exec('UPDATE users SET last_login_at = now(), phone_verified_at = COALESCE(phone_verified_at, now()) WHERE id = $1', [user.id]);
    });
    return this.issueSession(user.id, chosen.organization_id, chosen.role, meta);
  }

  private async memberships(userId: string): Promise<{ organization_id: string; organization_name: string; role: Role }[]> {
    return this.db.tx({ userId }, (tx) =>
      tx.query(
        `SELECT ur.organization_id, o.name AS organization_name, ur.role
         FROM user_roles ur JOIN organizations o ON o.id = ur.organization_id
         WHERE ur.user_id = $1 AND ur.status = 'ACTIVE' AND o.status = 'ACTIVE' AND o.deleted_at IS NULL
         ORDER BY ur.created_at DESC`,
        [userId],
      ),
    );
  }

  // -- Sessions ---------------------------------------------------------------------------------

  private async issueSession(userId: string, orgId: string, role: Role, meta: ClientMeta, familyId?: string): Promise<IssuedSession> {
    const sessionId = uuidv7();
    const refreshToken = randomToken(48);
    await this.db.pool.query(
      `INSERT INTO user_sessions (id, user_id, refresh_token_hash, token_family_id, organization_id, platform, ip, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'WEB', $6, $7, now() + make_interval(secs => $8))`,
      [sessionId, userId, sha256(refreshToken), familyId ?? uuidv7(), orgId, meta.ip ?? null, meta.userAgent ?? null, REFRESH_TTL_SECONDS],
    );
    const accessToken = jwt.sign({ org: orgId, role, sid: sessionId }, config().jwtSecret, {
      algorithm: 'HS256',
      expiresIn: ACCESS_TTL_SECONDS,
      subject: userId,
      issuer: JWT_ISSUER,
    });
    const user = await this.me({ userId, orgId, role, sessionId });
    return { session: { access_token: accessToken, expires_in: ACCESS_TTL_SECONDS, user }, refreshToken };
  }

  /**
   * Exchanges a refresh token for a new pair. Each token works once: presenting one that was already
   * exchanged (outside a short leeway for simultaneous tabs) means it leaked, so every session
   * descended from the same sign-in is revoked.
   */
  async refresh(refreshToken: string | undefined, meta: ClientMeta): Promise<IssuedSession> {
    const expired = () => AppError.unauthenticated('Your session has ended. Sign in again.');
    if (!refreshToken) throw expired();
    this.limiter.hit(`refresh:ip:${meta.ip}`, 60, 60_000);

    const session = (
      await this.db.pool.query(
        `SELECT id, user_id, organization_id, token_family_id, revoked_at, expires_at < now() AS is_expired,
                rotated_at, rotated_at < now() - make_interval(secs => $2) AS rotated_long_ago
         FROM user_sessions WHERE refresh_token_hash = $1`,
        [sha256(refreshToken), REFRESH_LEEWAY_SECONDS],
      )
    ).rows[0];
    if (!session || session.is_expired) throw expired();
    if (session.revoked_at || session.rotated_long_ago) {
      await this.revokeFamily(session.token_family_id);
      this.logger.warn(`Refresh token reuse detected; session family ${session.token_family_id} revoked`);
      throw expired();
    }
    if (!session.rotated_at) {
      await this.db.pool.query('UPDATE user_sessions SET rotated_at = now() WHERE id = $1 AND rotated_at IS NULL', [session.id]);
    }

    const membership = (await this.memberships(session.user_id)).find((m) => m.organization_id === session.organization_id);
    const user = (await this.db.pool.query('SELECT status FROM users WHERE id = $1 AND deleted_at IS NULL', [session.user_id])).rows[0];
    if (!membership || user?.status !== 'ACTIVE') {
      await this.revokeFamily(session.token_family_id);
      throw expired();
    }
    return this.issueSession(session.user_id, membership.organization_id, membership.role, meta, session.token_family_id);
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const session = (await this.db.pool.query('SELECT token_family_id FROM user_sessions WHERE refresh_token_hash = $1', [sha256(refreshToken)])).rows[0];
    if (session) await this.revokeFamily(session.token_family_id);
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.db.pool.query('UPDATE user_sessions SET revoked_at = now() WHERE token_family_id = $1 AND revoked_at IS NULL', [familyId]);
  }

  async switchOrganization(auth: AuthContext, organizationId: string): Promise<IssuedSession> {
    const membership = (await this.memberships(auth.userId)).find((m) => m.organization_id === organizationId);
    if (!membership) throw AppError.notFound('Organization');
    const current = (await this.db.pool.query('SELECT token_family_id FROM user_sessions WHERE id = $1 AND user_id = $2', [auth.sessionId, auth.userId])).rows[0];
    if (current) await this.revokeFamily(current.token_family_id);
    return this.issueSession(auth.userId, membership.organization_id, membership.role, auth);
  }

  async me(auth: Pick<AuthContext, 'userId' | 'orgId' | 'role' | 'sessionId'>): Promise<Me> {
    const memberships = await this.memberships(auth.userId);
    return this.db.tx(auth, async (tx) => {
      const user = await tx.one<{ id: string; full_name: string; phone: string | null }>('SELECT id, full_name, phone FROM users WHERE id = $1', [auth.userId]);
      const org = await tx.one<Me['organization']>('SELECT id, name, type, currency, timezone FROM organizations WHERE id = app_org()');
      if (!user || !org) throw AppError.unauthenticated();
      const tenant = auth.role === 'TENANT' ? await tx.one<{ id: string }>('SELECT id FROM tenants WHERE user_id = $1 AND deleted_at IS NULL', [auth.userId]) : null;
      const vendor = auth.role === 'VENDOR' ? await tx.one<{ id: string }>('SELECT id FROM vendors WHERE user_id = $1 AND deleted_at IS NULL', [auth.userId]) : null;
      return {
        id: user.id,
        full_name: user.full_name,
        phone: user.phone,
        role: auth.role,
        organization: { ...org, currency: org.currency.trim() },
        memberships,
        tenant_id: tenant?.id ?? null,
        vendor_id: vendor?.id ?? null,
      };
    });
  }

  /** Development aid for the sign-in page. Empty outside development. */
  async demoAccounts(): Promise<DemoAccount[]> {
    if (!config().devExposeOtp) throw AppError.notFound();
    const phones = DEMO_ACCOUNTS.map((a) => a.phone);
    const existing = (await this.db.pool.query('SELECT phone FROM users WHERE phone = ANY($1) AND deleted_at IS NULL', [phones])).rows.map((r) => r.phone);
    return DEMO_ACCOUNTS.filter((a) => existing.includes(a.phone));
  }
}

/**
 * One-time-code requests and checks allowed per network address per minute. Development mode,
 * where the code is shown on screen and automated tests sign in many users from one machine,
 * allows more. The per-phone limit and the attempt lockout are the same in every mode.
 */
function perAddressLimit(): number {
  return config().devExposeOtp ? 600 : 20;
}

function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}${'*'.repeat(Math.max(0, phone.length - 5))}${phone.slice(-2)}`;
}
