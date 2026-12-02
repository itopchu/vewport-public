import {
  BadRequestException,
  Body,
  Controller,
  forwardRef,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import * as bcrypt from 'bcryptjs';
import {
  OrgRole,
  type ApiSuccessResponse,
  type ClearSamplesResult,
  type ClearWorkspaceResult,
  type CompleteOnboardingResult,
  type FeatureUsage,
  type OnboardingState,
  type WidgetShowcaseResult,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { AuthService } from '../auth/auth.service';
import { AUTH_THROTTLE } from '../auth/auth.constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { OrganizationsService } from '../organizations/organizations.service';
import { UsersService } from '../users/users.service';
import { ClearWorkspaceDto } from './dto/clear-workspace.dto';
import { CompleteOnboardingDto } from './dto/complete-onboarding.dto';
import { FeatureUsageResponseDto } from './dto/feature-usage-response.dto';
import { OnboardingService } from './onboarding.service';

@Controller('onboarding')
@ApiTags('Onboarding')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
export class OnboardingController {
  private readonly logger = new Logger(OnboardingController.name);

  constructor(
    private readonly onboardingService: OnboardingService,
    private readonly organizations: OrganizationsService,
    private readonly users: UsersService,
    @Inject(forwardRef(() => AuthService))
    private readonly auth: AuthService,
  ) {}

  @Get('state')
  @Roles(OrgRole.VIEWER, OrgRole.EDITOR, OrgRole.ADMIN, OrgRole.OWNER)
  @ApiOperation({ summary: 'Get first-run onboarding state for the current org' })
  @ApiResponse({ status: 200, description: 'Onboarding state retrieved' })
  async getState(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<OnboardingState>> {
    const data = await this.onboardingService.getState(orgId);
    return { success: true, data };
  }

  @Get('feature-usage')
  @Roles(OrgRole.VIEWER, OrgRole.EDITOR, OrgRole.ADMIN, OrgRole.OWNER)
  @ApiOperation({
    summary:
      'Which optional features this org has actually used — gates the contextual tips',
  })
  @ApiResponse({
    status: 200,
    description: 'Feature usage flags retrieved',
    type: FeatureUsageResponseDto,
  })
  async getFeatureUsage(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<FeatureUsage>> {
    const data = await this.onboardingService.getFeatureUsage(orgId);
    return { success: true, data };
  }

  @Post('complete')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER)
  @ApiOperation({
    summary:
      'Record the welcome answers and, when seedSamples is true, seed a tailored plan-capped sample workspace',
  })
  @ApiResponse({ status: 200, description: 'Onboarding completed' })
  async complete(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CompleteOnboardingDto,
  ): Promise<ApiSuccessResponse<CompleteOnboardingResult>> {
    const data = await this.onboardingService.complete(orgId, user.id, dto);
    return { success: true, data };
  }

  @Post('skip')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER)
  @ApiOperation({ summary: 'Finish onboarding without seeding any sample content' })
  @ApiResponse({ status: 200, description: 'Onboarding skipped' })
  async skip(@Org() orgId: string): Promise<ApiSuccessResponse<OnboardingState>> {
    const data = await this.onboardingService.skip(orgId);
    return { success: true, data };
  }

  @Post('clear-samples')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER)
  @ApiOperation({ summary: 'Remove all sample content seeded during onboarding' })
  @ApiResponse({ status: 200, description: 'Sample content cleared' })
  async clearSamples(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<ClearSamplesResult>> {
    const data = await this.onboardingService.clearSamples(orgId);
    return { success: true, data };
  }

  @Post('widget-showcase')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @Roles(OrgRole.OWNER)
  @ApiOperation({
    summary:
      'Seed (or idempotently re-create) a sample playlist that demonstrates every widget kind — one 1920×1080 design per widget, all looped on one unbound isSample playlist. A second call replaces the prior showcase rather than duplicating it.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Widget showcase seeded; returns the (re)created counts, the playlist id, and the refreshed onboarding state',
  })
  @ApiResponse({
    status: 403,
    description: 'Caller is not the OWNER of the active organization',
  })
  async widgetShowcase(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<WidgetShowcaseResult>> {
    const data = await this.onboardingService.seedWidgetShowcase(
      orgId,
      user.id,
    );
    return { success: true, data };
  }

  @Post('clear-workspace')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @Roles(OrgRole.OWNER)
  @ApiOperation({
    summary:
      'Irreversibly delete ALL of the active workspace content (designs, media, compositions, playlists, screens, video walls, schedules, groups, org templates, recordings) and re-arm onboarding (fresh-newcomer). Re-checks the password and a retyped workspace name; requires step-up 2FA when enabled. KEEPS the account, members, plan, API keys, webhooks, SSO and invitations.',
  })
  @ApiResponse({
    status: 200,
    description: 'Workspace cleared; returns counts and the re-armed onboarding state',
  })
  @ApiResponse({ status: 400, description: 'Confirmation name does not match' })
  @ApiResponse({ status: 401, description: 'Password or 2FA code incorrect' })
  @ApiResponse({ status: 403, description: 'Caller is not the OWNER of the active organization' })
  async clearWorkspace(
    @Org() orgId: string,
    @CurrentUser() current: AuthenticatedUser,
    @Body() dto: ClearWorkspaceDto,
  ): Promise<ApiSuccessResponse<ClearWorkspaceResult>> {
    const org = await this.organizations.findById(orgId);
    if (dto.confirmName.trim().toLowerCase() !== org.name.trim().toLowerCase()) {
      throw new BadRequestException(
        'Confirmation name does not match the workspace name',
      );
    }

    const user = await this.users.findById(current.id);
    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) {
      this.logger.warn(
        `Workspace clear rejected for org ${orgId} by user ${user.id}: password mismatch`,
      );
      throw new UnauthorizedException('Password is incorrect');
    }

    // Mandatory step-up 2FA: a destructive reset cannot ride a stolen/forgotten
    // session + leaked password alone when the account has an authenticator.
    if (user.totpEnabled) {
      await this.auth.verifyStepUpTotp(user, dto.totpCode);
    }

    const data = await this.onboardingService.clearWorkspace(orgId);
    this.logger.warn(
      `Workspace ${orgId} cleared by OWNER ${user.id} (` +
        `${data.removed.media} media, ${data.removed.designs} designs, ` +
        `${data.removed.screens} screens removed)`,
    );
    return { success: true, data };
  }
}
