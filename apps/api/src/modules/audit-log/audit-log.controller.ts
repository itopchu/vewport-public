import { Controller, Get, Query, UseGuards } from '@nestjs/common';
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
  type PaginatedResult,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AuditLogService } from './audit-log.service';
import { AuditLogEntryResponseDto } from './dto/audit-log-entry-response.dto';

/**
 * Read-only audit-log surface. The log is written internally by other
 * modules via {@link AuditLogService.record} — there is intentionally
 * no public write endpoint.
 *
 * Access is restricted to OWNER + ADMIN: the trail records sensitive
 * people/security actions and is not for editors or viewers.
 */
@Controller('audit-log')
@ApiTags('Audit Log')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class AuditLogController {
  constructor(private readonly auditLog: AuditLogService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'List people-action audit entries for the active organization (newest first, paginated).',
  })
  @ApiResponse({ status: 200, description: 'Audit entries returned.' })
  @ApiResponse({
    status: 403,
    description: 'Role not permitted — owner/admin only.',
  })
  async list(
    @Org() orgId: string,
    @Query() query: PaginationDto,
  ): Promise<
    ApiSuccessResponse<AuditLogEntryResponseDto[]> & {
      meta: PaginatedResult<AuditLogEntryResponseDto>['meta'];
    }
  > {
    const result = await this.auditLog.list(orgId, query);
    return {
      success: true,
      data: result.data.map((entry) => AuditLogEntryResponseDto.from(entry)),
      meta: result.meta,
    };
  }
}
