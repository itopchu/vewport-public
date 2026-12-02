import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  OrgRole,
  type ApiSuccessResponse,
  type SavedDataSourceSummary,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { DataSourcesService } from './data-sources.service';
import { CreateDataSourceDto } from './dto/create-data-source.dto';
import { UpdateDataSourceDto } from './dto/update-data-source.dto';

/**
 * P1c managed-auth — the saved data-source registry. A table/chart widget
 * references a saved source by id (`DataSourceConfig.dataSourceId`); the widget
 * proxy resolves it server-side with the decrypted auth header. Secrets are
 * write-only — never returned (only `hasSecret` + `secretHint`).
 */
@Controller('data-sources')
@ApiTags('Data sources')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
export class DataSourcesController {
  constructor(private readonly dataSources: DataSourcesService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List the org’s saved data sources (no secrets)' })
  @ApiResponse({ status: 200, description: 'Saved data sources' })
  async findAll(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<SavedDataSourceSummary[]>> {
    return { success: true, data: await this.dataSources.findAll(orgId) };
  }

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a saved data source (optionally authenticated)' })
  @ApiResponse({ status: 201, description: 'Created' })
  @ApiResponse({ status: 400, description: 'Invalid auth shape or missing secret' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDataSourceDto,
  ): Promise<ApiSuccessResponse<SavedDataSourceSummary>> {
    return {
      success: true,
      data: await this.dataSources.create(orgId, user.id, dto),
    };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a saved data source (no secret)' })
  @ApiResponse({ status: 200, description: 'Saved data source' })
  @ApiResponse({ status: 404, description: 'Not found in this organization' })
  async findOne(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<SavedDataSourceSummary>> {
    return { success: true, data: await this.dataSources.findOneSummary(orgId, id) };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update a saved data source (secret PATCH semantics)' })
  @ApiResponse({ status: 200, description: 'Updated' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateDataSourceDto,
  ): Promise<ApiSuccessResponse<SavedDataSourceSummary>> {
    return { success: true, data: await this.dataSources.update(orgId, id, dto) };
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Delete a saved data source' })
  @ApiResponse({ status: 204, description: 'Deleted' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.dataSources.remove(orgId, id);
  }
}
