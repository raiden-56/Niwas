import { Body, Controller, Get, HttpCode, Module, Post, Req, Res } from '@nestjs/common';
import { config } from '../../config.js';
import { Auth, Public, type AuthContext } from '../../shared/auth.js';
import { Db } from '../../shared/db.js';
import { clientMeta, list, one, readCookie } from '../../shared/http.js';
import { parse, z, zPhone, zText, zUuid } from '../../shared/validation.js';
import { IdentityService, REFRESH_TTL_SECONDS, type IssuedSession } from './identity.service.js';

const REFRESH_COOKIE = 'pm_rt';
const zOtp = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

const OtpBody = z.object({ phone: zPhone });
const RegisterBody = z.object({
  challenge_id: zUuid,
  otp: zOtp,
  full_name: zText(120, 2),
  organization_name: zText(160, 2),
  organization_type: z.enum(['INDIVIDUAL_OWNER', 'MANAGEMENT_FIRM']),
});
const LoginBody = z.object({ challenge_id: zUuid, otp: zOtp, organization_id: zUuid.optional() });
const SwitchBody = z.object({ organization_id: zUuid });

@Controller()
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    private readonly db: Db,
  ) {}

  /** The refresh token lives only in an httpOnly cookie limited to the auth endpoints. */
  private respond(res: any, issued: IssuedSession) {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, {
      httpOnly: true,
      sameSite: 'strict',
      secure: config().isProduction,
      path: '/api/v1/auth',
      maxAge: REFRESH_TTL_SECONDS * 1000,
    });
    return one(issued.session);
  }

  private clearCookie(res: any) {
    res.clearCookie(REFRESH_COOKIE, { httpOnly: true, sameSite: 'strict', secure: config().isProduction, path: '/api/v1/auth' });
  }

  @Public()
  @Get('health')
  async health() {
    return { status: 'ok', db: await this.db.ping() };
  }

  @Public()
  @Post('auth/otp')
  @HttpCode(200)
  async otp(@Body() body: unknown, @Req() req: any) {
    const { phone } = parse(OtpBody, body);
    return one(await this.identity.requestOtp(phone, clientMeta(req)));
  }

  @Public()
  @Post('auth/register')
  async register(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.respond(res, await this.identity.register(parse(RegisterBody, body), clientMeta(req)));
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: any, @Res({ passthrough: true }) res: any) {
    return this.respond(res, await this.identity.login(parse(LoginBody, body), clientMeta(req)));
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(200)
  async refresh(@Req() req: any, @Res({ passthrough: true }) res: any) {
    try {
      return this.respond(res, await this.identity.refresh(readCookie(req, REFRESH_COOKIE), clientMeta(req)));
    } catch (err) {
      this.clearCookie(res);
      throw err;
    }
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: any, @Res({ passthrough: true }) res: any) {
    await this.identity.logout(readCookie(req, REFRESH_COOKIE));
    this.clearCookie(res);
  }

  @Post('auth/switch-organization')
  @HttpCode(200)
  async switchOrganization(@Auth() auth: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: any) {
    const { organization_id } = parse(SwitchBody, body);
    return this.respond(res, await this.identity.switchOrganization(auth, organization_id));
  }

  @Get('me')
  async me(@Auth() auth: AuthContext) {
    return one(await this.identity.me(auth));
  }

  @Public()
  @Get('dev/demo-accounts')
  async demoAccounts() {
    return list(await this.identity.demoAccounts());
  }
}

@Module({ controllers: [IdentityController], providers: [IdentityService], exports: [IdentityService] })
export class IdentityModule {}
