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
  OrgRole,
  type PaginationMeta,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AssignScreensDto } from './dto/assign-screens.dto';
import { CreateScreenGroupDto } from './dto/create-screen-group.dto';
import { ListGroupsQueryDto } from './dto/list-groups-query.dto';
import {
  ScreenGroupListItemDto,
  ScreenGroupResponseDto,
} from './dto/screen-group-response.dto';
import { UpdateScreenGroupDto } from './dto/update-screen-group.dto';
import { ScreenGroupsService } from './screen-groups.service';

@Controller('screen-groups')
@ApiTags('Screen Groups')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class ScreenGroupsController {
  constructor(private readonly groups: ScreenGroupsService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List screen groups (paginated)' })
  @ApiResponse({
    status: 200,
    description: 'Groups returned',
    type: [ScreenGroupListItemDto],
  })
  async list(
    @Org() orgId: string,
    @Query() query: ListGroupsQueryDto,
  ): Promise<
    ApiSuccessResponse<ScreenGroupListItemDto[]> & { meta: PaginationMeta }
  > {
    const result = await this.groups.findAll(orgId, query);
    const data = result.data.map((row) =>
      ScreenGroupListItemDto.from(row.group, row.screenCount),
    );
    return { success: true, data, meta: result.meta };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a new screen group' })
  @ApiResponse({
    status: 201,
    description: 'Group created',
    type: ScreenGroupResponseDto,
  })
  @ApiResponse({ status: 409, description: 'A group with this name already exists' })
  async create(
    @Org() orgId: string,
    @Body() dto: CreateScreenGroupDto,
  ): Promise<ApiSuccessResponse<ScreenGroupResponseDto>> {
    const group = await this.groups.create(orgId, dto);
    return {
      success: true,
      data: ScreenGroupResponseDto.from(group, []),
    };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a screen group with its screen ids' })
  @ApiResponse({
    status: 200,
    description: 'Group returned',
    type: ScreenGroupResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Group not found' })
  async findOne(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<ScreenGroupResponseDto>> {
    const { group, screenIds } = await this.groups.findOne(orgId, id);
    return {
      success: true,
      data: ScreenGroupResponseDto.from(group, screenIds),
    };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update a screen group' })
  @ApiResponse({
    status: 200,
    description: 'Group updated',
    type: ScreenGroupResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Group not found' })
  @ApiResponse({ status: 409, description: 'A group with this name already exists' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateScreenGroupDto,
  ): Promise<ApiSuccessResponse<ScreenGroupResponseDto>> {
    const group = await this.groups.update(orgId, id, dto);
    const detail = await this.groups.findOne(orgId, group.id);
    return {
      success: true,
      data: ScreenGroupResponseDto.from(detail.group, detail.screenIds),
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a screen group (cascades join rows)' })
  @ApiResponse({ status: 204, description: 'Group deleted' })
  @ApiResponse({ status: 404, description: 'Group not found' })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.groups.remove(orgId, id);
  }

  @Post(':id/screens')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Assign screens to a group (idempotent)' })
  @ApiResponse({ status: 204, description: 'Screens assigned' })
  @ApiResponse({ status: 400, description: 'One or more screens do not belong to this organization' })
  @ApiResponse({ status: 404, description: 'Group not found' })
  async assignScreens(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignScreensDto,
  ): Promise<void> {
    await this.groups.assignScreens(orgId, id, dto.screenIds);
  }

  @Delete(':id/screens/:screenId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Remove a screen from a group' })
  @ApiResponse({ status: 204, description: 'Screen removed from group' })
  @ApiResponse({ status: 404, description: 'Group or screen not found in this organization' })
  async unassignScreen(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('screenId', new ParseUUIDPipe()) screenId: string,
  ): Promise<void> {
    await this.groups.unassignScreen(orgId, id, screenId);
  }
}
