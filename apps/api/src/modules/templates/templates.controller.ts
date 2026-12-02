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
  Query,
  UseGuards,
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
  type DesignTemplatesListPage,
  OrgRole,
} from '@vewport/shared-types';
import { CheckLimit } from '../../common/decorators/check-limit.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { LimitsGuard } from '../../common/guards/limits.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { DesignResponseDto } from '../designs/dto/design-response.dto';
import { CreateDesignFromTemplateDto } from './dto/create-design-from-template.dto';
import { CreateTemplateDto } from './dto/create-template.dto';
import { ListTemplatesQueryDto } from './dto/list-templates-query.dto';
import { TemplateResponseDto } from './dto/template-response.dto';
import { UpdateTemplateDto } from './dto/update-template.dto';
import { TemplatesService } from './templates.service';

@Controller('templates')
@ApiTags('Templates')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'List templates visible to the caller (system + own-org). Filter by category or free-text query.',
  })
  @ApiResponse({ status: 200, description: 'Templates returned' })
  async list(
    @Org() orgId: string,
    @Query() query: ListTemplatesQueryDto,
  ): Promise<ApiSuccessResponse<DesignTemplatesListPage>> {
    const page = await this.templates.findAll(orgId, query);
    return {
      success: true,
      data: {
        data: page.data.map((t) => TemplateResponseDto.from(t)),
        meta: page.meta,
      },
    };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a single template including full canvas data' })
  @ApiResponse({ status: 200, description: 'Template returned', type: TemplateResponseDto })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async findOne(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<TemplateResponseDto>> {
    const template = await this.templates.findOne(orgId, id);
    return { success: true, data: TemplateResponseDto.from(template) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.EDITOR, OrgRole.ADMIN, OrgRole.OWNER)
  @ApiOperation({
    summary:
      "Save an existing Design as a reusable organization-level template. Only editors+ can create, and the source Design must belong to the caller's organization.",
  })
  @ApiResponse({
    status: 201,
    description: 'Template created',
    type: TemplateResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Source design not found' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateTemplateDto,
  ): Promise<ApiSuccessResponse<TemplateResponseDto>> {
    const created = await this.templates.createFromDesign(orgId, user.id, dto);
    return { success: true, data: TemplateResponseDto.from(created) };
  }

  @Patch(':id')
  @Roles(OrgRole.ADMIN, OrgRole.OWNER)
  @ApiOperation({
    summary:
      'Update editable metadata (name, description, category) on a user-owned template. System templates are immutable. Requires ADMIN or OWNER.',
  })
  @ApiResponse({
    status: 200,
    description: 'Template updated',
    type: TemplateResponseDto,
  })
  @ApiResponse({ status: 403, description: 'System templates cannot be edited' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTemplateDto,
  ): Promise<ApiSuccessResponse<TemplateResponseDto>> {
    const updated = await this.templates.update(orgId, id, dto);
    return { success: true, data: TemplateResponseDto.from(updated) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.ADMIN, OrgRole.OWNER)
  @ApiOperation({
    summary:
      'Delete a user-owned template. System templates are immutable. Requires ADMIN or OWNER.',
  })
  @ApiResponse({ status: 204, description: 'Template deleted' })
  @ApiResponse({ status: 403, description: 'System templates cannot be deleted' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.templates.remove(orgId, id);
  }

  @Post(':id/create-design')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  // Cloning a template mints a new Design, so it MUST pass the same designs
  // quota gate as the direct create path (DesignsController.create). Without
  // it this endpoint was a plan-limit bypass. TenantGuard (class-level) runs
  // first, so req.orgId is set before LimitsGuard reads it.
  @UseGuards(LimitsGuard)
  @CheckLimit('designs')
  @ApiOperation({
    summary:
      'Clone a template into a new Design owned by the caller organization. Increments template.usage_count.',
  })
  @ApiResponse({
    status: 201,
    description: 'Design created from template',
    type: DesignResponseDto,
  })
  @ApiResponse({
    status: 403,
    description:
      'Plan design limit reached — response carries PLAN_LIMIT_EXCEEDED payload',
  })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async createDesign(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateDesignFromTemplateDto,
  ): Promise<ApiSuccessResponse<DesignResponseDto>> {
    const design = await this.templates.createDesignFromTemplate(
      orgId,
      user.id,
      id,
      dto,
    );
    return { success: true, data: DesignResponseDto.from(design) };
  }
}
