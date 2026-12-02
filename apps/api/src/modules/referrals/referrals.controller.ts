import { Controller, Get, UseGuards } from '@nestjs/common';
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
  type ReferralState,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ReferralsService } from './referrals.service';

/**
 * Read surface for the active organization's referral program.
 *
 * Restricted to OWNER + ADMIN: the referral code controls a perk that mutates
 * the org's plan/limits when it qualifies, so it sits with the same roles that
 * manage billing and webhooks — editors and viewers do not see it. Org-scoped
 * via {@link TenantGuard}; the code is minted lazily on the first GET.
 *
 * The global `v1` prefix is applied in `main.ts` (`setGlobalPrefix`), so the
 * bare controller path here resolves to `GET /v1/referrals` — matching the
 * bare-path convention every other controller uses (`@Controller('billing')`,
 * `@Controller('designs')`, …).
 */
@Controller('referrals')
@ApiTags('Referrals')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Get the active organization’s referral state — its share code + link, the referrals it has made, and the rewarded-vs-cap counter. The code is minted on first access.',
  })
  @ApiResponse({ status: 200, description: 'Referral state returned.' })
  @ApiResponse({
    status: 403,
    description: 'Role not permitted — owner/admin only.',
  })
  async getState(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<ReferralState>> {
    const state = await this.referrals.getState(orgId);
    return { success: true, data: state };
  }
}
