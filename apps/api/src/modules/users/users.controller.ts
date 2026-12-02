import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Patch,
  Post,
  Res,
  UnauthorizedException,
  UseGuards,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import * as bcrypt from 'bcryptjs';
import type { Response } from 'express';
import type { ApiSuccessResponse, AuthUser } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { MailService } from '../../mail/mail.service';
import { AuthService } from '../auth/auth.service';
import { AUTH_THROTTLE } from '../auth/auth.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AccountDeletionService } from './account-deletion.service';
import type { DeleteAccountResult } from './account-deletion.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { SetPasswordDto } from './dto/set-password.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserProfileDto } from './dto/user-profile.dto';
import { User } from './entities/user.entity';
import {
  PASSWORD_REUSED_CODE,
  PasswordHistoryService,
} from './password-history.service';
import { UsersService } from './users.service';

const BCRYPT_ROUNDS = 12;

function toAuthUser(user: User): AuthUser {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    avatarUrl: user.avatarUrl,
    emailVerified: user.emailVerified,
    systemRole: user.systemRole,
    totpEnabled: user.totpEnabled,
    mustSetPassword: user.mustSetPassword,
    lastActiveOrgId: user.lastActiveOrgId ?? null,
  };
}

@Controller('users/me')
@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class UsersController {
  private readonly logger = new Logger(UsersController.name);
  private readonly appUrl: string;

  constructor(
    private readonly users: UsersService,
    private readonly accountDeletion: AccountDeletionService,
    private readonly passwordHistory: PasswordHistoryService,
    @Inject(forwardRef(() => AuthService))
    private readonly auth: AuthService,
    private readonly mail: MailService,
    config: ConfigService<EnvConfig, true>,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true });
  }

  @Get()
  @ApiOperation({ summary: 'Get the authenticated user profile' })
  @ApiOkResponse({ type: UserProfileDto })
  @ApiResponse({ status: 401, description: 'Access token missing or invalid' })
  async me(
    @CurrentUser() current: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<AuthUser>> {
    const user = await this.users.findById(current.id);
    return { success: true, data: toAuthUser(user) };
  }

  @Patch()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Partially update the authenticated user profile' })
  @ApiOkResponse({ type: UserProfileDto })
  @ApiResponse({ status: 400, description: 'Empty or invalid body' })
  @ApiResponse({ status: 401, description: 'Access token missing or invalid' })
  async updateMe(
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ): Promise<ApiSuccessResponse<AuthUser>> {
    const hasFirstName = Object.prototype.hasOwnProperty.call(dto, 'firstName');
    const hasLastName = Object.prototype.hasOwnProperty.call(dto, 'lastName');
    const hasAvatar = Object.prototype.hasOwnProperty.call(dto, 'avatarUrl');
    if (!hasFirstName && !hasLastName && !hasAvatar) {
      throw new BadRequestException(
        'Request body must include at least one of firstName, lastName, or avatarUrl',
      );
    }

    const patch: { firstName?: string; lastName?: string; avatarUrl?: string | null } = {};
    if (hasFirstName && dto.firstName !== undefined) {
      patch.firstName = dto.firstName;
    }
    if (hasLastName && dto.lastName !== undefined) {
      patch.lastName = dto.lastName;
    }
    if (hasAvatar) {
      patch.avatarUrl = dto.avatarUrl ?? null;
    }

    const updated = await this.users.updateProfile(current.id, patch);
    return { success: true, data: toAuthUser(updated) };
  }

  @Post('set-password')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary:
      'Set the FIRST local password for a federated (Google/Apple) account that has none yet. Only valid while the account is flagged mustSetPassword; clears the flag. Vewport keeps no OAuth-only accounts.',
  })
  @ApiOkResponse({ type: UserProfileDto })
  @ApiResponse({ status: 400, description: 'Account already has a password, or weak password' })
  @ApiResponse({ status: 401, description: 'Access token missing or invalid' })
  async setPassword(
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: SetPasswordDto,
  ): Promise<ApiSuccessResponse<AuthUser>> {
    const user = await this.users.findById(current.id);
    if (!user.mustSetPassword) {
      throw new BadRequestException(
        'This account already has a password. Use change-password instead.',
      );
    }
    // Reuse check runs here too. The account's stored digest is an unguessable
    // random placeholder the user has never seen, so the "current password"
    // arm cannot fire — but the account may still carry HISTORY (it can have
    // held a real password before, e.g. a local signup that later linked a
    // provider), and that history must still be honoured.
    await this.passwordHistory.assertNotReused(
      user.id,
      dto.password,
      user.passwordHash,
    );

    const newHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
    await this.users.setInitialPassword(user.id, newHash);
    // The outgoing digest is deliberately NOT retired into history: it is the
    // random placeholder, not a password the user ever chose, and retiring it
    // would burn one of the retained slots on a value nobody can present.
    const updated = await this.users.findById(user.id);
    this.logger.log(`Initial password set for user ${user.id}; account is no longer OAuth-only`);
    return { success: true, data: toAuthUser(updated) };
  }

  @Post('change-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary:
      'Change the authenticated user password. Revokes all refresh tokens; live access tokens remain valid until expiry.',
  })
  @ApiNoContentResponse({ description: 'Password changed; refresh tokens revoked' })
  @ApiResponse({ status: 401, description: 'Current password incorrect or token invalid' })
  @ApiResponse({ status: 400, description: 'New password fails policy' })
  async changePassword(
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
  ): Promise<void> {
    const user = await this.users.findById(current.id);
    const ok = await bcrypt.compare(dto.currentPassword, user.passwordHash);
    if (!ok) {
      this.logger.warn(`Password change rejected for user ${user.id}: current password mismatch`);
      throw new UnauthorizedException('Current password is incorrect');
    }

    // "Is the new password the current one?" is answered here for FREE instead
    // of by a second bcrypt comparison inside assertNotReused. The compare
    // above proved `dto.currentPassword` is the password behind
    // `user.passwordHash`; bcrypt.compare(p, h) is true exactly when p is that
    // password. So the plaintexts being equal settles it either way, and
    // passing `null` below skips a ~60ms hash without loosening the rule by
    // one case. (Both plaintexts are already in memory on this request — no
    // new secret is exposed by comparing them.)
    if (dto.newPassword === dto.currentPassword) {
      this.logger.warn(
        `Password change rejected for user ${user.id}: new password equals the current one`,
      );
      throw new BadRequestException({
        statusCode: 400,
        code: PASSWORD_REUSED_CODE,
        message:
          'This password was used recently on this account. Choose a password you have not used before.',
      });
    }
    await this.passwordHistory.assertNotReused(user.id, dto.newPassword, null);

    const newHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
    // Credential write + history retirement in ONE transaction: a failed history
    // write must roll the password change back, not leave the new password with
    // its predecessor un-retired (which would let it be reused immediately).
    await this.users.setPasswordAndRetire(
      user.id,
      newHash,
      user.passwordHash,
      this.passwordHistory,
    );
    await this.auth.revokeAllForUser(user.id, 'password-change');
    this.logger.log(`Password changed for user ${user.id}; all refresh tokens revoked`);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary:
      'Permanently delete the authenticated account. Re-checks the password and a retyped email, hard-deletes every workspace the user solely owns (and all its content), removes the user from shared workspaces, anonymises the user row and revokes all sessions.',
  })
  @ApiOkResponse({
    description:
      'Account deleted. Returns how many owned workspaces were removed and how many shared workspaces the user left.',
  })
  @ApiResponse({ status: 400, description: 'Confirmation email does not match' })
  @ApiResponse({ status: 401, description: 'Password incorrect or token invalid' })
  @ApiResponse({
    status: 409,
    description:
      'OWNER_HAS_MEMBERS — the user owns a workspace that still has other members; transfer ownership or remove them first.',
  })
  async deleteAccount(
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: DeleteAccountDto,
  ): Promise<ApiSuccessResponse<DeleteAccountResult>> {
    const user = await this.users.findById(current.id);

    if (dto.confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
      throw new BadRequestException(
        'Confirmation email does not match your account email',
      );
    }

    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) {
      this.logger.warn(
        `Account deletion rejected for user ${user.id}: password mismatch`,
      );
      throw new UnauthorizedException('Password is incorrect');
    }

    // Mandatory step-up 2FA: an account protected by an authenticator cannot be
    // deleted on a stolen/forgotten session + leaked password alone.
    if (user.totpEnabled) {
      await this.auth.verifyStepUpTotp(user, dto.totpCode);
    }

    const result = await this.accountDeletion.deleteAccount(user.id);
    this.logger.warn(
      `Account ${user.id} permanently deleted (` +
        `${result.deletedOrganizations} workspaces removed, ` +
        `${result.leftOrganizations} left)`,
    );
    return { success: true, data: result };
  }

  @Post('resend-verification')
  @Throttle(AUTH_THROTTLE)
  @ApiOperation({
    summary:
      'Resend the email-verification message. Issues a single-use 24h token and dispatches it via MailService.',
  })
  @ApiResponse({ status: 202, description: 'Verification email dispatched' })
  @ApiNoContentResponse({ description: 'Email already verified' })
  @ApiResponse({ status: 401, description: 'Access token missing or invalid' })
  async resendVerification(
    @CurrentUser() current: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiSuccessResponse<{ dispatched: true }> | void> {
    const user = await this.users.findById(current.id);
    if (user.emailVerified) {
      res.status(HttpStatus.NO_CONTENT);
      return;
    }

    const rawToken = await this.users.issueEmailVerificationToken(user.id);
    const verifyUrl =
      `${this.appUrl.replace(/\/$/, '')}/verify-email?token=${rawToken}`;
    await this.mail.sendEmailVerification(user.email, verifyUrl);
    this.logger.log(`Verification email dispatched for user ${user.id}`);
    res.status(HttpStatus.ACCEPTED);
    return { success: true, data: { dispatched: true } };
  }
}
