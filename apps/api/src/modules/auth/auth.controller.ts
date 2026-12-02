import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type {
  ApiSuccessResponse,
  AuthOrganization,
  AuthSession,
  AuthUser,
  LoginResult,
  TotpEnrollment,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { AUTH_THROTTLE } from './auth.constants';
import { AuthService } from './auth.service';
import { extractRequestContext } from './request-context';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { AcceptInviteDto } from './dto/accept-invite.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { TotpActivateDto } from './dto/totp-activate.dto';
import { TotpVerifyDto } from './dto/totp-verify.dto';
import { TotpRecoveryDto } from './dto/totp-recovery.dto';
import { TotpDisableDto } from './dto/totp-disable.dto';
import {
  RevokeOtherSessionsResponseDto,
  UserSessionListResponseDto,
} from './dto/session-response.dto';
import type { AuthenticatedUser } from './types/authenticated-user';
import { isOdooStrategyEnabled } from './strategies/odoo.strategy';
import { isGoogleStrategyEnabled } from './strategies/google.strategy';
import { isMicrosoftStrategyEnabled } from './strategies/microsoft.strategy';
import { isGitHubStrategyEnabled } from './strategies/github.strategy';
import { isAppleStrategyEnabled } from './strategies/apple.strategy';

/**
 * Shape returned by `GET /auth/providers`. Booleans reflect whether the
 * matching env vars are set, so the web's login page can show only
 * the buttons that actually work. `local` is always true (we always
 * accept email + password). New providers are added as additive keys
 * — a missing key on the wire safely defaults to `false` on the web.
 */
export interface AuthProvidersResponse {
  local: true;
  google?: boolean;
  apple?: boolean;
  github?: boolean;
  microsoft?: boolean;
  odoo?: boolean;
}

@Controller('auth')
@ApiTags('Auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Builds the post-callback web URL. Tokens go in the URL fragment
   * (after `#`) so they never hit our access logs and never get
   * forwarded by the browser as a referrer. The web app's
   * `/oauth-callback` page parses them and hands them to the auth
   * store, exactly the same way it handles a successful login form.
   */
  private buildOAuthRedirectUrl(session: AuthSession, provider: string): string {
    const appUrl = this.configService.get('APP_URL', { infer: true }).replace(/\/$/, '');
    const fragment = new URLSearchParams({
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      refreshTokenExpiresAt: session.refreshTokenExpiresAt,
      provider,
    }).toString();
    return appUrl + '/oauth-callback#' + fragment;
  }

  private buildOAuthErrorUrl(provider: string, _message: string): string {
    const appUrl = this.configService.get('APP_URL', { infer: true }).replace(/\/$/, '');
    const params = new URLSearchParams({ provider, error: 'oauth_failed' }).toString();
    return appUrl + '/login?' + params;
  }

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Register a new user and create their organization' })
  @ApiResponse({ status: 201, description: 'Account created and session issued' })
  @ApiResponse({ status: 409, description: 'Email already in use' })
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AuthSession>> {
    const session = await this.authService.register(dto, extractRequestContext(req));
    return { success: true, data: session };
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Authenticate with email and password' })
  @ApiResponse({ status: 200, description: 'Session issued' })
  @ApiResponse({ status: 401, description: 'Invalid email or password' })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<LoginResult>> {
    const result = await this.authService.login(dto, extractRequestContext(req));
    return { success: true, data: result };
  }

  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Complete a 2FA login challenge with an authenticator code' })
  @ApiResponse({ status: 200, description: 'Session issued' })
  @ApiResponse({ status: 401, description: 'Challenge or code invalid/expired' })
  async totpVerify(
    @Body() dto: TotpVerifyDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AuthSession>> {
    const session = await this.authService.completeTotpChallenge(
      dto.challengeToken,
      dto.code,
      extractRequestContext(req),
    );
    return { success: true, data: session };
  }

  @Post('2fa/recovery')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Complete a 2FA login challenge with a one-time recovery code' })
  @ApiResponse({ status: 200, description: 'Session issued' })
  @ApiResponse({ status: 401, description: 'Challenge or recovery code invalid/used' })
  async totpRecovery(
    @Body() dto: TotpRecoveryDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AuthSession>> {
    const session = await this.authService.completeTotpRecovery(
      dto.challengeToken,
      dto.recoveryCode,
      extractRequestContext(req),
    );
    return { success: true, data: session };
  }

  @Post('2fa/enroll')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Start TOTP enrollment (returns secret + recovery codes once)' })
  @ApiResponse({ status: 200, description: 'Enrollment material issued' })
  async totpEnroll(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<TotpEnrollment>> {
    const enrollment = await this.authService.beginTotpEnrollment(user.id);
    return { success: true, data: enrollment };
  }

  @Post('2fa/activate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Activate 2FA by confirming an authenticator code' })
  @ApiResponse({ status: 200, description: '2FA activated' })
  @ApiResponse({ status: 401, description: 'Incorrect authentication code' })
  async totpActivate(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TotpActivateDto,
  ): Promise<ApiSuccessResponse<{ activated: true }>> {
    await this.authService.activateTotp(user.id, dto.code);
    return { success: true, data: { activated: true } };
  }

  @Delete('2fa')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Disable 2FA (re-checks password, revokes all sessions)' })
  @ApiResponse({ status: 200, description: '2FA disabled' })
  @ApiResponse({ status: 401, description: 'Incorrect password' })
  async totpDisable(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TotpDisableDto,
  ): Promise<ApiSuccessResponse<{ disabled: true }>> {
    await this.authService.disableTotp(user.id, dto.password);
    return { success: true, data: { disabled: true } };
  }

  @Post('2fa/recovery-codes')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Regenerate one-time recovery codes (invalidates the old set)',
  })
  @ApiResponse({ status: 200, description: 'New recovery codes issued' })
  @ApiResponse({ status: 400, description: '2FA is not enabled' })
  async totpRegenerateRecoveryCodes(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<{ recoveryCodes: string[] }>> {
    const recoveryCodes = await this.authService.regenerateRecoveryCodes(
      user.id,
    );
    return { success: true, data: { recoveryCodes } };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Rotate the refresh token and issue a new access token' })
  @ApiResponse({ status: 200, description: 'New session issued' })
  @ApiResponse({ status: 401, description: 'Refresh token invalid or expired' })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AuthSession>> {
    const session = await this.authService.refresh(dto.refreshToken, extractRequestContext(req));
    return { success: true, data: session };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a refresh token' })
  @ApiResponse({ status: 204, description: 'Refresh token revoked (idempotent)' })
  async logout(@Body() dto: RefreshTokenDto): Promise<void> {
    await this.authService.logout(dto.refreshToken);
  }

  /**
   * Login-session ("this device is signed in") management.
   *
   * NOTE for readers coming from the dashboard: this is NOT `/settings/devices`,
   * which manages paired SCREENS. These endpoints are about browser/app logins.
   *
   * Every route below is self-scoped: the user id comes from the verified
   * access token via `@CurrentUser`, never from the request body or path, so
   * there is no tenant or user parameter to tamper with.
   */
  @Get('sessions')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  // Throttled like every other session route. It reads only the caller's own
  // live rows and caps the result, but it is still a DB round trip a client
  // can issue in a loop, and it was the one route in this group with no limit.
  @Throttle(AUTH_THROTTLE)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "List the authenticated user's active login sessions",
    description:
      'Returns one entry per live session, never the refresh token or its hash. `currentSessionKnown` is false for access tokens minted before the session claim shipped; the list still returns, with every `current` flag false.',
  })
  @ApiResponse({ status: 200, description: 'Active sessions listed' })
  @ApiResponse({ status: 401, description: 'Not authenticated' })
  async listSessions(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<UserSessionListResponseDto>> {
    const result = await this.authService.listSessions(user.id, user.sessionId);
    return { success: true, data: UserSessionListResponseDto.from(result) };
  }

  /**
   * Revokes a single session. The service matches on (id AND the caller's user
   * id), so another user's session is unreachable — a mismatch is a 404, not a
   * 403, so the endpoint cannot be used to probe which session ids exist.
   */
  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard)
  @Throttle(AUTH_THROTTLE)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Revoke one of your own login sessions',
    description:
      "Marks the session's refresh token revoked so it can never be rotated again. Any access token already issued to that session stays valid until it expires (see JWT_EXPIRES_IN) — revocation stops renewal, it is not an instant kill.",
  })
  @ApiResponse({ status: 204, description: 'Session revoked (idempotent)' })
  @ApiResponse({ status: 400, description: 'Malformed session id' })
  @ApiResponse({ status: 401, description: 'Not authenticated' })
  @ApiResponse({
    status: 404,
    description: 'No such session for this user (also returned when it belongs to someone else)',
  })
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.authService.revokeSession(user.id, id);
  }

  @Post('sessions/revoke-others')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @Throttle(AUTH_THROTTLE)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Sign out every other device, keeping the current session',
    description:
      'Takes no body: the session to spare is read from the caller\'s verified token, so it cannot be spoofed. Returns 409 when the access token predates the session claim — the caller must sign in again rather than risk revoking their own session.',
  })
  @ApiResponse({ status: 200, description: 'Other sessions revoked' })
  @ApiResponse({ status: 401, description: 'Not authenticated, or the session claim is stale' })
  @ApiResponse({
    status: 409,
    description: 'Current session could not be identified; sign in again and retry',
  })
  async revokeOtherSessions(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<RevokeOtherSessionsResponseDto>> {
    const result = await this.authService.revokeOtherSessions(user.id, user.sessionId);
    return { success: true, data: RevokeOtherSessionsResponseDto.from(result) };
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Request a password reset email' })
  @ApiResponse({ status: 202, description: 'If the account exists, a reset email is dispatched' })
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
  ): Promise<ApiSuccessResponse<{ accepted: true }>> {
    await this.authService.forgotPassword(dto);
    return { success: true, data: { accepted: true } };
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Reset the account password using a token' })
  @ApiResponse({ status: 200, description: 'Password reset' })
  @ApiResponse({ status: 400, description: 'Reset token invalid or expired' })
  async resetPassword(
    @Body() dto: ResetPasswordDto,
  ): Promise<ApiSuccessResponse<{ reset: true }>> {
    await this.authService.resetPassword(dto);
    return { success: true, data: { reset: true } };
  }

  @Post('accept-invite')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary: 'Accept an organization invitation and set the account password',
    description:
      'Sets the FIRST password on an invited account. If the email already belongs to an established account, the membership is activated but the password is left untouched (409) — an invitation grants org access, not the right to re-credential an existing account.',
  })
  @ApiResponse({ status: 200, description: 'Invitation accepted and session issued' })
  @ApiResponse({ status: 401, description: 'Invitation token is invalid, used, or expired' })
  @ApiResponse({
    status: 409,
    description:
      'Account already has its own password — membership activated; sign in normally',
  })
  async acceptInvite(
    @Body() dto: AcceptInviteDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AuthSession>> {
    const session = await this.authService.acceptInvite(dto, extractRequestContext(req));
    return { success: true, data: session };
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary:
      'Consume an email-verification token. The token authenticates the request — no Authorization header required.',
  })
  @ApiResponse({ status: 200, description: 'Email marked verified' })
  @ApiResponse({ status: 401, description: 'Verification token is invalid, used, or expired' })
  @ApiResponse({ status: 400, description: 'Token payload fails validation' })
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
  ): Promise<ApiSuccessResponse<{ emailVerified: true }>> {
    await this.authService.verifyEmail(dto.token);
    return { success: true, data: { emailVerified: true } };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the authenticated user profile and organizations' })
  @ApiResponse({ status: 200, description: 'Profile returned' })
  @ApiResponse({ status: 401, description: 'Access token missing or invalid' })
  async me(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<{ user: AuthUser; organizations: AuthOrganization[] }>> {
    const profile = await this.authService.buildAuthProfile(user.id);
    return { success: true, data: profile };
  }

  @Get('providers')
  @ApiOperation({
    summary:
      'List which auth providers are configured on this deployment. The web login page consults this so it only renders buttons whose providers actually work.',
  })
  @ApiResponse({ status: 200, description: 'Provider availability returned' })
  providers(): ApiSuccessResponse<AuthProvidersResponse> {
    const data: AuthProvidersResponse = {
      local: true,
      google: isGoogleStrategyEnabled(this.configService),
      apple: isAppleStrategyEnabled(this.configService),
      microsoft: isMicrosoftStrategyEnabled(this.configService),
      github: isGitHubStrategyEnabled(this.configService),
      odoo: isOdooStrategyEnabled(this.configService),
    };
    return { success: true, data };
  }

  @Get('odoo')
  @UseGuards(AuthGuard('odoo'))
  @ApiOperation({
    summary:
      'Initiate the Odoo OAuth2 flow. Passport redirects the browser to the configured Odoo authorization endpoint. Only available when ODOO_OAUTH_HOST + ODOO_OAUTH_CLIENT_ID + ODOO_OAUTH_CLIENT_SECRET are all set.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to Odoo authorization endpoint' })
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  odooLogin(): void {
    // The AuthGuard handles the redirect; this method body never runs.
  }

  @Get('odoo/callback')
  @UseGuards(AuthGuard('odoo'))
  @ApiOperation({
    summary:
      'Handle the OAuth callback from Odoo. Mints a Vewport session and redirects the browser to the web app with tokens in the URL fragment.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to web with session in URL fragment' })
  async odooCallback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || !user.id) {
      return res.redirect(this.buildOAuthErrorUrl('odoo', 'Odoo sign-in failed'));
    }
    try {
      const session = await this.authService.issueSessionForUserId(
        user.id,
        extractRequestContext(req),
      );
      return res.redirect(this.buildOAuthRedirectUrl(session, 'odoo'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return res.redirect(this.buildOAuthErrorUrl('odoo', message));
    }
  }

  @Get('google')
  @UseGuards(AuthGuard('google'))
  @ApiOperation({
    summary:
      'Initiate the Google OAuth2 flow. Passport redirects the browser to the Google authorization endpoint. Only available when GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are both set.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to Google authorization endpoint' })
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  googleLogin(): void {
    // The AuthGuard handles the redirect; this method body never runs.
  }

  @Get('google/callback')
  @UseGuards(AuthGuard('google'))
  @ApiOperation({
    summary:
      'Handle the OAuth callback from Google. Mints a Vewport session and redirects the browser to the web app with tokens in the URL fragment.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to web with session in URL fragment' })
  async googleCallback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || !user.id) {
      return res.redirect(this.buildOAuthErrorUrl('google', 'Google sign-in failed'));
    }
    try {
      const session = await this.authService.issueSessionForUserId(
        user.id,
        extractRequestContext(req),
      );
      return res.redirect(this.buildOAuthRedirectUrl(session, 'google'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return res.redirect(this.buildOAuthErrorUrl('google', message));
    }
  }

  @Get('apple')
  @UseGuards(AuthGuard('apple'))
  @ApiOperation({
    summary:
      'Initiate the Sign in with Apple flow. Passport redirects the browser to Apple. Only available when APPLE_CLIENT_ID + APPLE_TEAM_ID + APPLE_KEY_ID + APPLE_PRIVATE_KEY are all set.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to Apple authorization endpoint' })
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  appleLogin(): void {
    // The AuthGuard handles the redirect; this method body never runs.
  }

  @Post('apple/callback')
  @UseGuards(AuthGuard('apple'))
  @ApiOperation({
    summary:
      'Handle the Sign in with Apple callback. Apple POSTs the result (response_mode=form_post); we mint a Vewport session and redirect the browser to the web app with tokens in the URL fragment.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to web with session in URL fragment' })
  async appleCallback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || !user.id) {
      return res.redirect(this.buildOAuthErrorUrl('apple', 'Apple sign-in failed'));
    }
    try {
      const session = await this.authService.issueSessionForUserId(
        user.id,
        extractRequestContext(req),
      );
      return res.redirect(this.buildOAuthRedirectUrl(session, 'apple'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return res.redirect(this.buildOAuthErrorUrl('apple', message));
    }
  }

  @Get('microsoft')
  @UseGuards(AuthGuard('microsoft'))
  @ApiOperation({
    summary:
      'Initiate the Microsoft OAuth2 flow. Passport redirects the browser to Azure AD / Microsoft Entra. Only available when MICROSOFT_CLIENT_ID + MICROSOFT_CLIENT_SECRET are both set.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to Microsoft authorization endpoint' })
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  microsoftLogin(): void {
    // The AuthGuard handles the redirect; this method body never runs.
  }

  @Get('microsoft/callback')
  @UseGuards(AuthGuard('microsoft'))
  @ApiOperation({
    summary:
      'Handle the OAuth callback from Microsoft. Mints a Vewport session and redirects the browser to the web app with tokens in the URL fragment.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to web with session in URL fragment' })
  async microsoftCallback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || !user.id) {
      return res.redirect(this.buildOAuthErrorUrl('microsoft', 'Microsoft sign-in failed'));
    }
    try {
      const session = await this.authService.issueSessionForUserId(
        user.id,
        extractRequestContext(req),
      );
      return res.redirect(this.buildOAuthRedirectUrl(session, 'microsoft'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return res.redirect(this.buildOAuthErrorUrl('microsoft', message));
    }
  }

  @Get('github')
  @UseGuards(AuthGuard('github'))
  @ApiOperation({
    summary:
      'Initiate the GitHub OAuth2 flow. Passport redirects the browser to the GitHub authorization endpoint. Only available when GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET are both set.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to GitHub authorization endpoint' })
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  githubLogin(): void {
    // The AuthGuard handles the redirect; this method body never runs.
  }

  @Get('github/callback')
  @UseGuards(AuthGuard('github'))
  @ApiOperation({
    summary:
      'Handle the OAuth callback from GitHub. Mints a Vewport session and redirects the browser to the web app with tokens in the URL fragment.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to web with session in URL fragment' })
  async githubCallback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const user = req.user as AuthenticatedUser | undefined;
    if (!user || !user.id) {
      return res.redirect(this.buildOAuthErrorUrl('github', 'GitHub sign-in failed'));
    }
    try {
      const session = await this.authService.issueSessionForUserId(
        user.id,
        extractRequestContext(req),
      );
      return res.redirect(this.buildOAuthRedirectUrl(session, 'github'));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return res.redirect(this.buildOAuthErrorUrl('github', message));
    }
  }
}
