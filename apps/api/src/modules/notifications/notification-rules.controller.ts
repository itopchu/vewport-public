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
import { CreateNotificationRuleDto } from './dto/create-notification-rule.dto';
import { NotificationRuleResponseDto } from './dto/notification-rule-response.dto';
import { UpdateNotificationRuleDto } from './dto/update-notification-rule.dto';
import { NotificationRulesService } from './notification-rules.service';

/**
 * CRUD surface for an organization's notification rules.
 *
 * Restricted to OWNER + ADMIN: a rule configures who gets emailed about
 * the org's operational state — editors and viewers do not manage it.
 * Every route is org-scoped via {@link TenantGuard}.
 */
@Controller('notification-rules')
@ApiTags('Notification Rules')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class NotificationRulesController {
  constructor(private readonly rules: NotificationRulesService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'List notification rules for the active organization (newest first).',
  })
  @ApiResponse({
    status: 200,
    description: 'Rules returned.',
    type: [NotificationRuleResponseDto],
  })
  @ApiResponse({ status: 403, description: 'Role not permitted — owner/admin only.' })
  async list(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<NotificationRuleResponseDto[]>> {
    const rules = await this.rules.findAll(orgId);
    return {
      success: true,
      data: rules.map((rule) => NotificationRuleResponseDto.from(rule)),
    };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Get a single notification rule.' })
  @ApiResponse({
    status: 200,
    description: 'Rule returned.',
    type: NotificationRuleResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Rule not found.' })
  async findOne(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<NotificationRuleResponseDto>> {
    const rule = await this.rules.findOne(orgId, id);
    return { success: true, data: NotificationRuleResponseDto.from(rule) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Create a notification rule.' })
  @ApiResponse({
    status: 201,
    description: 'Rule created.',
    type: NotificationRuleResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed — bad conditions for the chosen kind.',
  })
  async create(
    @Org() orgId: string,
    @Body() dto: CreateNotificationRuleDto,
  ): Promise<ApiSuccessResponse<NotificationRuleResponseDto>> {
    const rule = await this.rules.create(orgId, dto);
    return { success: true, data: NotificationRuleResponseDto.from(rule) };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Update a notification rule.' })
  @ApiResponse({
    status: 200,
    description: 'Rule updated.',
    type: NotificationRuleResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Validation failed.' })
  @ApiResponse({ status: 404, description: 'Rule not found.' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateNotificationRuleDto,
  ): Promise<ApiSuccessResponse<NotificationRuleResponseDto>> {
    const rule = await this.rules.update(orgId, id, dto);
    return { success: true, data: NotificationRuleResponseDto.from(rule) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary: 'Delete a notification rule (its fire-state events cascade away).',
  })
  @ApiResponse({ status: 204, description: 'Rule deleted.' })
  @ApiResponse({ status: 404, description: 'Rule not found.' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.rules.remove(orgId, id);
  }
}
