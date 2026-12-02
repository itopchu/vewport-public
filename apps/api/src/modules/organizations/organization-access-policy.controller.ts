import {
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
  AddOrganizationAccessRuleDto,
  OrganizationAccessPolicyDto,
  OrganizationAccessRuleDto,
  UpdateDomainAccessModeDto,
} from './dto/organization-access-policy.dto';
import { OrganizationAccessPolicyService } from './organization-access-policy.service';

/**
 * Invitation domain access policy (ADR 176; SECURITY.md I-34).
 *
 * Mode + allow/block entries gating who may be INVITED into (and accept an
 * invite for) the active organization. OWNER/ADMIN only — the same tier as the
 * verified-domain CRUD this policy builds on (`/organizations/me/domains`):
 * the ability to shape the list of who can join sits with the people who can
 * already invite. Both modes are INERT until the org has ≥1 VERIFIED domain.
 */
@Controller('organizations/me/access-policy')
@ApiTags('Organizations')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN)
@ApiBearerAuth('bearer')
@ApiHeader({ name: 'X-Org-Id', required: false })
export class OrganizationAccessPolicyController {
  constructor(
    private readonly policy: OrganizationAccessPolicyService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Get the organization's invitation access policy",
    description:
      "Mode ('off' | 'allowlist' | 'blocklist'), whether it is armed (≥1 verified domain), and the rule entries.",
  })
  @ApiResponse({ status: 200, type: OrganizationAccessPolicyDto })
  @ApiResponse({ status: 403, description: 'Caller is not an OWNER or ADMIN' })
  async get(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<OrganizationAccessPolicyDto>> {
    const { mode, armed, rules } = await this.policy.getPolicy(orgId);
    return {
      success: true,
      data: { mode, armed, rules: rules.map(OrganizationAccessRuleDto.from) },
    };
  }

  @Patch()
  @ApiOperation({
    summary: 'Switch the invitation access-policy mode',
    description:
      'Allowed even with zero verified domains — the mode is then stored but INERT (allow-all) ' +
      'until DNS verification of at least one domain completes.',
  })
  @ApiResponse({ status: 200, type: OrganizationAccessPolicyDto })
  @ApiResponse({ status: 400, description: 'Unknown mode value' })
  async setMode(
    @Org() orgId: string,
    @Body() dto: UpdateDomainAccessModeDto,
  ): Promise<ApiSuccessResponse<OrganizationAccessPolicyDto>> {
    await this.policy.setMode(orgId, dto.mode);
    // ADR 182 (consent-at-accept): no invite-time seat exists, so a policy
    // change needs no sweep — the accept arm refuses any pending invite the
    // tightened policy no longer allows, and there is no stub seat to revoke.
    const { mode, armed, rules } = await this.policy.getPolicy(orgId);
    return {
      success: true,
      data: { mode, armed, rules: rules.map(OrganizationAccessRuleDto.from) },
    };
  }

  @Post('rules')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add an allow or block entry',
    description:
      'Pattern is an exact email (contains "@") or a bare domain, stored lowercase. ' +
      'Duplicates within the same list are refused.',
  })
  @ApiResponse({ status: 201, type: OrganizationAccessRuleDto })
  @ApiResponse({ status: 400, description: 'Pattern is not a valid email or bare domain' })
  @ApiResponse({ status: 409, description: 'Entry already exists on this list' })
  async addRule(
    @Org() orgId: string,
    @Body() dto: AddOrganizationAccessRuleDto,
  ): Promise<ApiSuccessResponse<OrganizationAccessRuleDto>> {
    const row = await this.policy.addRule(orgId, dto.rule, dto.pattern);
    // ADR 182: no invite-time seat — the accept arm enforces the new rule; no
    // sweep needed.
    return { success: true, data: OrganizationAccessRuleDto.from(row) };
  }

  @Delete('rules/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove an allow or block entry',
    description: 'Takes effect on the next invite/accept immediately.',
  })
  @ApiResponse({ status: 204, description: 'Entry removed' })
  @ApiResponse({ status: 404, description: 'Entry not found in this organization' })
  async removeRule(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.policy.removeRule(orgId, id);
    // ADR 182: no invite-time seat — no sweep needed.
  }
}
