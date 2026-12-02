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
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { type ApiSuccessResponse, OrgRole } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  AddOrganizationDomainDto,
  OrganizationDomainDto,
} from './dto/organization-domain.dto';
import { OrganizationDomainsService } from './organization-domains.service';

/**
 * Organization email-domain ownership.
 *
 * SECURITY (P0, 2026-07-19): a verified domain is what authorizes an
 * organization's IdP to vouch for a person — see
 * `OrganizationDomain` for the cross-tenant takeover this closes. Every route
 * is OWNER/ADMIN only: the ability to claim a domain is the ability to expand
 * who SSO may add to the org, so it sits at the same level as managing the SAML
 * connection itself, not with ordinary member management.
 */
@Controller('organizations/me/domains')
@ApiTags('Organizations')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN)
@ApiBearerAuth('bearer')
@ApiHeader({ name: 'X-Org-Id', required: false })
export class OrganizationDomainsController {
  constructor(
    private readonly domains: OrganizationDomainsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List the email domains claimed by the active organization',
  })
  @ApiResponse({ status: 200, type: [OrganizationDomainDto] })
  @ApiResponse({ status: 403, description: 'Caller is not an OWNER or ADMIN' })
  async list(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<OrganizationDomainDto[]>> {
    const rows = await this.domains.list(orgId);
    return { success: true, data: rows.map(OrganizationDomainDto.from) };
  }

  @Post()
  @ApiOperation({
    summary: 'Claim an email domain and get the DNS TXT record to publish',
    description:
      'Creates an UNVERIFIED claim. The domain confers no authority until POST .../verify succeeds. ' +
      'Refused when another organization has already verified the domain.',
  })
  @ApiResponse({ status: 201, type: OrganizationDomainDto })
  @ApiResponse({ status: 400, description: 'Malformed domain, or a public email provider' })
  @ApiResponse({ status: 409, description: 'Domain already verified by another organization' })
  async add(
    @Org() orgId: string,
    @Body() dto: AddOrganizationDomainDto,
  ): Promise<ApiSuccessResponse<OrganizationDomainDto>> {
    const row = await this.domains.addDomain(orgId, dto.domain);
    return { success: true, data: OrganizationDomainDto.from(row) };
  }

  @Post(':id/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Prove domain ownership by reading its DNS TXT record',
    description:
      'Idempotent — re-verifying an already-verified domain returns it unchanged. ' +
      'A missing record returns 400 DOMAIN_VERIFICATION_PENDING, which is the normal state while DNS propagates.',
  })
  @ApiResponse({ status: 200, type: OrganizationDomainDto })
  @ApiResponse({ status: 400, description: 'TXT record missing or not matching' })
  @ApiResponse({ status: 404, description: 'Domain not found in this organization' })
  async verify(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<OrganizationDomainDto>> {
    const row = await this.domains.verifyDomain(orgId, id);
    // ADR 182 (consent-at-accept): arming the access policy needs no invitation
    // sweep — there is no invite-time seat, and the accept arm enforces the
    // now-armed policy on any pending invite.
    return { success: true, data: OrganizationDomainDto.from(row) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Release a claimed domain',
    description:
      'Immediately revokes the ability to provision or link users at this domain via SSO. ' +
      'Existing members are unaffected and keep signing in.',
  })
  @ApiResponse({ status: 204, description: 'Domain released' })
  @ApiResponse({ status: 404, description: 'Domain not found in this organization' })
  async remove(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.domains.removeDomain(orgId, id);
    // ADR 182 (consent-at-accept): no invite-time seat to sweep.
  }
}
