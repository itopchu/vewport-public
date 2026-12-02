import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type {
  AdminAccountSummary,
  AdminAuthUser,
  AdminLoginResult,
  AdminSession,
  AdminTotpEnrollment,
  ApiSuccessResponse,
} from '@vewport/shared-types';
import { PlatformAuditAction } from '@vewport/shared-types';
import { resolveClientIp } from '../../common/util/client-ip';
import { AUTH_THROTTLE } from '../auth/auth.constants';
import { PlatformAuditService } from '../admin/platform-audit.service';
import { AdminAuthService, type AdminRequestContext } from './admin-auth.service';
import { AdminAuthGuard } from './guards/admin-auth.guard';
import { CfAccessGuard } from './guards/cf-access.guard';
import { AdminProxyGuard } from './guards/admin-proxy.guard';
import { RequireActivatedTotpGuard } from './guards/require-activated-totp.guard';
import { CurrentAdmin } from './decorators/current-admin.decorator';
import type { AuthenticatedAdmin } from './types/authenticated-admin';
import { AdminLoginDto } from './dto/admin-login.dto';
import { AdminTotpVerifyDto } from './dto/admin-totp-verify.dto';
import { AdminTotpRecoveryDto } from './dto/admin-totp-recovery.dto';
import { AdminRefreshDto } from './dto/admin-refresh.dto';
import { AdminTotpActivateDto } from './dto/admin-totp-activate.dto';
import { CreateAdminAccountDto } from './dto/create-admin-account.dto';

function extractContext(req: Request): AdminRequestContext {
  const userAgentHeader = req.headers['user-agent'];
  const userAgent = Array.isArray(userAgentHeader)
    ? userAgentHeader[0]
    : userAgentHeader;
  return {
    ipAddress: resolveClientIp(req) ?? undefined,
    userAgent: userAgent ?? undefined,
  };
}

/**
 * Platform-admin authentication + account management for admin.vewport.com.
 * A SEPARATE identity from the tenant `/auth/*` — distinct credentials,
 * distinct tokens (different secret + `aud: vewport-admin`), distinct sessions.
 * Sits behind the Cloudflare Zero Trust email-OTP edge gate (Layer 0); these
 * endpoints add the admin password + mandatory TOTP (Layer 1). The unguarded
 * login/refresh/2fa endpoints are rate-limited; everything else requires a
 * valid admin access token.
 */
@Controller('admin/auth')
@ApiTags('Admin Auth')
@UseGuards(AdminProxyGuard, CfAccessGuard)
export class AdminAuthController {
  constructor(
    private readonly adminAuth: AdminAuthService,
    private readonly audit: PlatformAuditService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Authenticate a platform admin (email + password)' })
  @ApiResponse({ status: 200, description: 'Admin session or a TOTP challenge' })
  @ApiResponse({ status: 401, description: 'Invalid credentials or account locked' })
  @ApiResponse({ status: 503, description: 'Admin authentication not configured' })
  async login(
    @Body() dto: AdminLoginDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminLoginResult>> {
    const result = await this.adminAuth.login(
      dto.email,
      dto.password,
      extractContext(req),
    );
    return { success: true, data: result };
  }

  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Complete an admin 2FA challenge with an authenticator code' })
  @ApiResponse({ status: 200, description: 'Admin session issued' })
  @ApiResponse({ status: 401, description: 'Challenge or code invalid/expired' })
  async totpVerify(
    @Body() dto: AdminTotpVerifyDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminSession>> {
    const session = await this.adminAuth.completeTotpChallenge(
      dto.challengeToken,
      dto.code,
      extractContext(req),
    );
    return { success: true, data: session };
  }

  @Post('2fa/recovery')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Complete an admin 2FA challenge with a one-time recovery code' })
  @ApiResponse({ status: 200, description: 'Admin session issued' })
  @ApiResponse({ status: 401, description: 'Challenge or recovery code invalid/used' })
  async totpRecovery(
    @Body() dto: AdminTotpRecoveryDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminSession>> {
    const session = await this.adminAuth.completeTotpRecovery(
      dto.challengeToken,
      dto.recoveryCode,
      extractContext(req),
    );
    return { success: true, data: session };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({ summary: 'Rotate the admin refresh token and issue a new access token' })
  @ApiResponse({ status: 200, description: 'New admin session issued' })
  @ApiResponse({ status: 401, description: 'Refresh token invalid or expired' })
  async refresh(
    @Body() dto: AdminRefreshDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminSession>> {
    const session = await this.adminAuth.refresh(
      dto.refreshToken,
      extractContext(req),
    );
    return { success: true, data: session };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an admin refresh token' })
  @ApiResponse({ status: 204, description: 'Refresh token revoked (idempotent)' })
  async logout(@Body() dto: AdminRefreshDto): Promise<void> {
    await this.adminAuth.logout(dto.refreshToken);
  }

  @Get('me')
  @UseGuards(AdminAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the authenticated admin profile' })
  @ApiResponse({ status: 200, description: 'Admin profile returned' })
  @ApiResponse({ status: 401, description: 'Admin access token missing or invalid' })
  async me(
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ): Promise<ApiSuccessResponse<AdminAuthUser>> {
    const profile = await this.adminAuth.getProfile(admin.id);
    return { success: true, data: profile };
  }

  @Post('2fa/enroll')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Start TOTP enrollment (secret + recovery codes, shown once)' })
  @ApiResponse({ status: 200, description: 'Enrollment material issued' })
  @ApiResponse({ status: 400, description: 'Two-factor already enabled' })
  async totpEnroll(
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ): Promise<ApiSuccessResponse<AdminTotpEnrollment>> {
    const enrollment = await this.adminAuth.beginTotpEnrollment(admin.id);
    return { success: true, data: enrollment };
  }

  @Post('2fa/activate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Activate TOTP by confirming a code; returns a full admin session',
  })
  @ApiResponse({ status: 200, description: 'TOTP activated; full session issued' })
  @ApiResponse({ status: 401, description: 'Incorrect authentication code' })
  async totpActivate(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Body() dto: AdminTotpActivateDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminSession>> {
    // The current request carries the restricted pre-TOTP `enroll` token;
    // activation re-mints a FULL session the console can use everywhere.
    const session = await this.adminAuth.activateTotp(
      admin.id,
      dto.code,
      extractContext(req),
    );
    return { success: true, data: session };
  }

  @Get('accounts')
  @UseGuards(AdminAuthGuard, RequireActivatedTotpGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List platform-admin accounts' })
  @ApiResponse({ status: 200, description: 'Admin directory' })
  async listAccounts(): Promise<ApiSuccessResponse<AdminAccountSummary[]>> {
    const data = await this.adminAuth.listAccounts();
    return { success: true, data };
  }

  @Post('accounts')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AdminAuthGuard, RequireActivatedTotpGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new platform-admin account' })
  @ApiResponse({ status: 201, description: 'Admin account created' })
  @ApiResponse({ status: 409, description: 'Email already in use' })
  async createAccount(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Body() dto: CreateAdminAccountDto,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminAccountSummary>> {
    const data = await this.adminAuth.createAccount(dto);
    await this.audit.record({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: PlatformAuditAction.CREATE_ADMIN,
      targetType: 'admin',
      targetId: data.id,
      metadata: { targetLabel: data.email },
      ip: resolveClientIp(req),
    });
    return { success: true, data };
  }

  @Post('accounts/:id/disable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard, RequireActivatedTotpGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Disable an admin account (revokes its sessions)' })
  @ApiResponse({ status: 200, description: 'Account disabled' })
  @ApiResponse({ status: 400, description: 'Cannot disable the last active admin' })
  @ApiResponse({ status: 403, description: 'Cannot disable your own account' })
  async disableAccount(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminAccountSummary>> {
    const data = await this.adminAuth.setAccountActive(admin.id, id, false);
    await this.audit.record({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: PlatformAuditAction.DISABLE_ADMIN,
      targetType: 'admin',
      targetId: id,
      metadata: {
        targetLabel: data.email,
        before: { isActive: true },
        after: { isActive: false },
      },
      ip: resolveClientIp(req),
    });
    return { success: true, data };
  }

  @Post('accounts/:id/enable')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminAuthGuard, RequireActivatedTotpGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Re-enable a disabled admin account' })
  @ApiResponse({ status: 200, description: 'Account enabled' })
  async enableAccount(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<ApiSuccessResponse<AdminAccountSummary>> {
    const data = await this.adminAuth.setAccountActive(admin.id, id, true);
    await this.audit.record({
      actorUserId: admin.id,
      actorEmail: admin.email,
      action: PlatformAuditAction.ENABLE_ADMIN,
      targetType: 'admin',
      targetId: id,
      metadata: {
        targetLabel: data.email,
        before: { isActive: false },
        after: { isActive: true },
      },
      ip: resolveClientIp(req),
    });
    return { success: true, data };
  }
}
