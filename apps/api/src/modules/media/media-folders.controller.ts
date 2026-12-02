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
import {
  type ApiSuccessResponse,
  type MediaFolder as MediaFolderDTO,
  OrgRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateFolderDto } from './dto/create-folder.dto';
import {
  MediaFolderResponseDto,
  toMediaFolderResponse,
} from './dto/folder-response.dto';
import { UpdateFolderDto } from './dto/update-folder.dto';
import { MediaFoldersService } from './services/media-folders.service';

/**
 * Media folders CRUD (RFC §9). A sibling controller of {@link MediaController}
 * at the same `media` base — the static `folders` segment is registered FIRST
 * (see media.module providers/controllers order) so it is never shadowed by
 * `media/:id`. Same guards / role gates / `ApiSuccessResponse` envelope as the
 * media controller. The `v1` global prefix makes the live paths
 * `/v1/media/folders[...]`.
 */
@Controller('media/folders')
@ApiTags('Media Folders')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class MediaFoldersController {
  constructor(private readonly folders: MediaFoldersService) {}

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      "List the organization's media folders as a FLAT array (each carries its parentId). The web client assembles the tree itself.",
  })
  @ApiResponse({
    status: 200,
    description: 'Folders returned (flat list)',
    type: [MediaFolderResponseDto],
  })
  async list(
    @Org() orgId: string,
  ): Promise<ApiSuccessResponse<MediaFolderDTO[]>> {
    const rows = await this.folders.list(orgId);
    // Flat list is the wire contract (#21): the server no longer assembles a
    // `tree` the web client discarded — the client nests its sidebar from the
    // flat array's `parentId`s. `MediaFolderTreeNode` stays in shared-types for
    // that client-side assembly.
    return { success: true, data: rows.map(toMediaFolderResponse) };
  }

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a media folder (optionally nested under a parent)' })
  @ApiResponse({
    status: 201,
    description: 'Folder created',
    type: MediaFolderResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Parent folder not found in this organization' })
  @ApiResponse({ status: 409, description: 'A folder with that name already exists here' })
  async create(
    @Org() orgId: string,
    @Body() dto: CreateFolderDto,
  ): Promise<ApiSuccessResponse<MediaFolderDTO>> {
    const folder = await this.folders.create(orgId, dto);
    return { success: true, data: toMediaFolderResponse(folder) };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Rename and/or reparent a media folder (cycle-safe — cannot move into itself or a descendant)',
  })
  @ApiResponse({
    status: 200,
    description: 'Folder updated',
    type: MediaFolderResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid move (into itself / a descendant) or empty name',
  })
  @ApiResponse({ status: 404, description: 'Folder (or new parent) not found in this organization' })
  @ApiResponse({ status: 409, description: 'A folder with that name already exists at the destination' })
  async update(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateFolderDto,
  ): Promise<ApiSuccessResponse<MediaFolderDTO>> {
    const folder = await this.folders.update(orgId, id, dto);
    return { success: true, data: toMediaFolderResponse(folder) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Delete a media folder — child folders + media entries are orphaned to its parent (or root), never deleted',
  })
  @ApiResponse({ status: 204, description: 'Folder deleted; content reparented' })
  @ApiResponse({ status: 404, description: 'Folder not found in this organization' })
  @ApiResponse({
    status: 409,
    description: 'A child folder would collide with an existing folder at the destination',
  })
  async remove(
    @Org() orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.folders.remove(orgId, id);
  }
}
