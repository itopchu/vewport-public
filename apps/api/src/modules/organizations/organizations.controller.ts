import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,

  Inject, Optional,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  OrgRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { CurrentMembership } from '../../common/decorators/current-membership.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CreateEnrollmentTokenDto } from './dto/create-enrollment-token.dto';
import {
  EnrollmentTokenResultDto,
  EnrollmentTokenSummaryDto,
} from './dto/enrollment-token-response.dto';
import {
  OrganizationDetailDto,
  OrganizationSummaryDto,
} from './dto/organization-detail.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import type { Organization } from './entities/organization.entity';
import type { Membership } from './entities/membership.entity';
import { OrganizationsService, effectiveLimitsFor } from './organizations.service';
import { EnrollmentTokenService } from './services/enrollment-token.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

@Controller('organizations')
@ApiTags('Organizations')
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly enrollmentTokens: EnrollmentTokenService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'List the organizations the authenticated user is an active member of',
  })
  @ApiResponse({ status: 200, description: 'Memberships returned', type: [OrganizationSummaryDto] })
  @ApiResponse({ status: 401, description: 'Access token missing or invalid' })
  async listMine(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<OrganizationSummaryDto[]>> {
    const memberships = await this.organizations.listForUser(user.id);
    const data: OrganizationSummaryDto[] = memberships.map(({ organization, role }) => ({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      plan: organization.plan,
      role,
    }));
    return { success: true, data };
  }

  @Get('me/current')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiBearerAuth('bearer')
  @ApiHeader({
    name: 'X-Org-Id',
    required: false,
    description:
      'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
  })
  @ApiOperation({
    summary:
      'Return the active organization resolved from the X-Org-Id header (or the only active membership)',
  })
  @ApiResponse({ status: 200, description: 'Active organization returned', type: OrganizationDetailDto })
  @ApiResponse({ status: 400, description: 'X-Org-Id header missing/invalid when multiple memberships exist' })
  @ApiResponse({ status: 403, description: 'User has no active membership in the requested organization' })
  async getCurrent(
    @Org() orgId: string,
    @CurrentMembership() membership: Membership,
  ): Promise<ApiSuccessResponse<OrganizationDetailDto>> {
    const org = await this.organizations.findById(orgId);
    const detail = this.toDetail(org, membership.role);
    return { success: true, data: detail };
  }

  @Get('me/admin-ping')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @ApiOperation({
    summary: 'RBAC probe: succeeds only for OWNER or ADMIN of the active organization',
  })
  @ApiResponse({ status: 200, description: 'Caller has admin or owner role' })
  @ApiResponse({ status: 403, description: 'Caller lacks the required role' })
  async adminPing(
    @Org() orgId: string,
    @CurrentMembership() membership: Membership,
  ): Promise<ApiSuccessResponse<{ orgId: string; role: OrgRole }>> {
    return { success: true, data: { orgId, role: membership.role } };
  }

  @Patch('me')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @ApiOperation({
    summary:
      'Patch the active organization (OWNER-only). Supports name, slug, settings.timezone, settings.locale. Changing slug invalidates any kiosk URLs and integrations that reference the old slug; uniqueness is enforced (409 on collision).',
  })
  @ApiResponse({ status: 200, description: 'Organization updated', type: OrganizationDetailDto })
  @ApiResponse({ status: 400, description: 'Empty body or invalid field' })
  @ApiResponse({ status: 403, description: 'Caller is not the OWNER of the active organization' })
  @ApiResponse({ status: 409, description: 'Slug already taken by another organization' })
  async updateMe(
    @Org() orgId: string,
    @CurrentMembership() membership: Membership,
    @Body() dto: UpdateOrganizationDto,
  ): Promise<ApiSuccessResponse<OrganizationDetailDto>> {
    const hasName = Object.prototype.hasOwnProperty.call(dto, 'name');
    const hasSlug = Object.prototype.hasOwnProperty.call(dto, 'slug');
    const hasTimezone = Object.prototype.hasOwnProperty.call(dto, 'timezone');
    const hasLocale = Object.prototype.hasOwnProperty.call(dto, 'locale');
    const hasBusinessProfile = Object.prototype.hasOwnProperty.call(
      dto,
      'businessProfile',
    );
    const hasDisableSelfServicePairing = Object.prototype.hasOwnProperty.call(
      dto,
      'disableSelfServicePairing',
    );
    const hasDisconnectPin = Object.prototype.hasOwnProperty.call(
      dto,
      'disconnectPin',
    );
    const hasDefaultContentPlaylistId = Object.prototype.hasOwnProperty.call(
      dto,
      'defaultContentPlaylistId',
    );
    if (
      !hasName &&
      !hasSlug &&
      !hasTimezone &&
      !hasLocale &&
      !hasBusinessProfile &&
      !hasDisableSelfServicePairing &&
      !hasDisconnectPin &&
      !hasDefaultContentPlaylistId
    ) {
      throw new BadRequestException(
        'Request body must include at least one of name, slug, timezone, locale, businessProfile, disableSelfServicePairing, disconnectPin, or defaultContentPlaylistId',
      );
    }

    const updated = await this.organizations.updateMe(orgId, {
      name: hasName ? dto.name?.trim() : undefined,
      slug: hasSlug ? dto.slug : undefined,
      timezone: hasTimezone ? dto.timezone : undefined,
      locale: hasLocale ? dto.locale : undefined,
      businessProfile: hasBusinessProfile ? dto.businessProfile : undefined,
      disableSelfServicePairing: hasDisableSelfServicePairing
        ? dto.disableSelfServicePairing
        : undefined,
      // Pass the raw PIN through ONLY when the key is present so an absent key
      // never clears an existing PIN. The service hashes it (or clears on
      // null/""); the plaintext never leaves this method.
      disconnectPin: hasDisconnectPin ? dto.disconnectPin ?? null : undefined,
      // Present key with a uuid SETS the schedule-gap default; explicit null
      // CLEARS it; absent key leaves it unchanged. The service validates the
      // playlist is in this org before persisting.
      defaultContentPlaylistId: hasDefaultContentPlaylistId
        ? dto.defaultContentPlaylistId ?? null
        : undefined,
    });
    return { success: true, data: this.toDetail(updated, membership.role) };
  }

  // ===========================================================================
  // Enrollment tokens — no-code screen provisioning (pairing-redesign P3.2).
  //
  // An OWNER/ADMIN mints a one-time, expiring, org-scoped enrollment token; a
  // fresh player opens `play.vewport.com?enroll=<token>` and self-binds with NO
  // on-screen code. The plaintext token is returned ONCE at mint; the list/revoke
  // endpoints never expose plaintext or hash.
  // ===========================================================================

  @Post('me/enrollment-tokens')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @ApiOperation({
    summary:
      'Mint a one-time, expiring enrollment token for no-code screen provisioning (OWNER/ADMIN). The plaintext token is shown ONCE.',
  })
  @ApiResponse({ status: 201, description: 'Enrollment token minted', type: EnrollmentTokenResultDto })
  @ApiResponse({ status: 403, description: 'Caller is not OWNER/ADMIN of the active organization' })
  async createEnrollmentToken(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateEnrollmentTokenDto,
  ): Promise<ApiSuccessResponse<EnrollmentTokenResultDto>> {
    const result = await this.enrollmentTokens.issueEnrollmentToken(
      orgId,
      user.id,
      {
        expiresInSeconds: dto.expiresInSeconds,
        label: dto.label,
        maxUses: dto.maxUses,
      },
    );
    return {
      success: true,
      data: {
        token: result.token,
        id: result.id,
        expiresAt: result.expiresAt.toISOString(),
        label: result.label,
        maxUses: result.maxUses,
      },
    };
  }

  @Get('me/enrollment-tokens')
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @ApiOperation({
    summary:
      'List the active organization\'s enrollment tokens (OWNER/ADMIN). Secret-free summaries — no plaintext or hash.',
  })
  @ApiResponse({ status: 200, description: 'Enrollment tokens returned', type: [EnrollmentTokenSummaryDto] })
  @ApiResponse({ status: 403, description: 'Caller is not OWNER/ADMIN of the active organization' })
  async listEnrollmentTokens(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<EnrollmentTokenSummaryDto[]>> {
    const tokens = await this.enrollmentTokens.listForOrg(orgId);
    const data: EnrollmentTokenSummaryDto[] = tokens.map((t) => ({
      id: t.id,
      label: t.label,
      expiresAt: t.expiresAt.toISOString(),
      usedAt: t.usedAt ? t.usedAt.toISOString() : null,
      useCount: t.useCount,
      maxUses: t.maxUses,
      createdAt: t.createdAt.toISOString(),
    }));
    return { success: true, data };
  }

  @Delete('me/enrollment-tokens/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiBearerAuth('bearer')
  @ApiHeader({ name: 'X-Org-Id', required: false })
  @ApiOperation({
    summary: 'Revoke (delete) an enrollment token (OWNER/ADMIN). Idempotent at the URL — 404 if unknown.',
  })
  @ApiResponse({ status: 204, description: 'Enrollment token revoked' })
  @ApiResponse({ status: 403, description: 'Caller is not OWNER/ADMIN of the active organization' })
  @ApiResponse({ status: 404, description: 'Enrollment token not found in this organization' })
  async revokeEnrollmentToken(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.enrollmentTokens.revoke(orgId, id);
  }

  private toDetail(org: Organization, role: OrgRole): OrganizationDetailDto {
    const settings = (org.settings ?? {}) as { timezone?: string; locale?: string };
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      plan: org.plan,
      role,
      branding: org.branding,
      limits: this.softwareRights?.hasPurchasedVersion() ? effectiveLimitsFor(org, this.softwareRights) : org.limits,
      timezone: typeof settings.timezone === 'string' ? settings.timezone : 'UTC',
      locale: typeof settings.locale === 'string' ? settings.locale : 'en',
      businessProfile: org.businessProfile ?? null,
      disableSelfServicePairing: org.disableSelfServicePairing ?? false,
      // Presence flag only — the hash itself is never exposed.
      disconnectPinRequired: Boolean(org.disconnectPinHash),
      // Schedule-gap default content (ADR 181 follow-up). The id only — the
      // dashboard resolves the name from its playlist list (the picker already
      // loads it), keeping this mapper synchronous and query-free.
      defaultContentPlaylistId: org.defaultContentPlaylistId ?? null,
      createdAt: org.createdAt.toISOString(),
      updatedAt: org.updatedAt.toISOString(),
    };
  }
}
