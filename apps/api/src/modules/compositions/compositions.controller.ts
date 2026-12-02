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
  Put,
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
  type CompositionDependents,
  OrgRole,
  SystemRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import {
  CompositionsService,
  type CompositionOwnershipScope,
} from './compositions.service';
import { CompositionResponseDto } from './dto/composition-response.dto';
import { CreateCompositionDto } from './dto/create-composition.dto';
import { DuplicateCompositionDto } from './dto/duplicate-composition.dto';
import { ListCompositionsQueryDto } from './dto/list-compositions-query.dto';
import { SavePlacementsDto } from './dto/save-placements.dto';
import { UpdateCompositionDto } from './dto/update-composition.dto';
import { UploadCompositionThumbnailDto } from './dto/upload-composition-thumbnail.dto';

export interface CompositionsListEnvelope {
  data: CompositionResponseDto[];
  nextCursor: string | null;
}

@Controller('compositions')
@ApiTags('Compositions')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class CompositionsController {
  constructor(private readonly compositions: CompositionsService) {}

  /**
   * Build the per-client ownership scope from a `CurrentUser`.
   * SUPER_ADMIN bypasses the creator filter (regulatory access),
   * mirroring the Designs / Media modules.
   */
  private ownershipFor(user: AuthenticatedUser): CompositionOwnershipScope {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List compositions (keyset paged)' })
  @ApiResponse({ status: 200, description: 'Compositions returned' })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListCompositionsQueryDto,
  ): Promise<ApiSuccessResponse<CompositionsListEnvelope>> {
    const page = await this.compositions.findAll(
      orgId,
      query,
      this.ownershipFor(user),
    );
    return {
      success: true,
      data: {
        data: page.data.map((c) => CompositionResponseDto.fromSummary(c)),
        nextCursor: page.nextCursor,
      },
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Create a new (empty) composition' })
  @ApiResponse({ status: 201, description: 'Composition created' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCompositionDto,
  ): Promise<ApiSuccessResponse<CompositionResponseDto>> {
    const composition = await this.compositions.create(orgId, user.id, dto);
    return { success: true, data: CompositionResponseDto.from(composition) };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a single composition including placements' })
  @ApiResponse({ status: 200, description: 'Composition returned', type: CompositionResponseDto })
  @ApiResponse({ status: 404, description: 'Composition not found' })
  async findOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<CompositionResponseDto>> {
    const composition = await this.compositions.findOne(
      orgId,
      id,
      this.ownershipFor(user),
    );
    return { success: true, data: CompositionResponseDto.from(composition) };
  }

  @Get(':id/dependents')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'Reverse-dependency snapshot — which playlists reference this composition',
  })
  @ApiResponse({ status: 200, description: 'Dependents returned' })
  @ApiResponse({ status: 404, description: 'Composition not found' })
  async dependents(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<CompositionDependents>> {
    const result = await this.compositions.getDependents(
      orgId,
      id,
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Update composition metadata (name, description, background)' })
  @ApiResponse({ status: 200, description: 'Composition updated', type: CompositionResponseDto })
  @ApiResponse({ status: 404, description: 'Composition not found' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCompositionDto,
  ): Promise<ApiSuccessResponse<CompositionResponseDto>> {
    const composition = await this.compositions.update(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: CompositionResponseDto.from(composition) };
  }

  @Put(':id/placements')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Replace the placements array; bumps currentVersion. Optimistic concurrency via expectedVersion.',
  })
  @ApiResponse({ status: 200, description: 'Placements saved', type: CompositionResponseDto })
  @ApiResponse({
    status: 409,
    description:
      'Version mismatch — body contains `{ latestVersion, latestPlacements }`',
  })
  @ApiResponse({
    status: 422,
    description:
      'A placement references content that does not exist or is not owned by the editor',
  })
  async savePlacements(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SavePlacementsDto,
  ): Promise<ApiSuccessResponse<CompositionResponseDto>> {
    const composition = await this.compositions.savePlacements(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: CompositionResponseDto.from(composition) };
  }

  @Post(':id/duplicate')
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Duplicate a composition (placements copied verbatim)' })
  @ApiResponse({ status: 201, description: 'Duplicate created', type: CompositionResponseDto })
  async duplicate(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DuplicateCompositionDto,
  ): Promise<ApiSuccessResponse<CompositionResponseDto>> {
    const composition = await this.compositions.duplicate(
      orgId,
      user.id,
      id,
      dto,
      this.ownershipFor(user),
    );
    return { success: true, data: CompositionResponseDto.from(composition) };
  }

  @Post(':id/thumbnail')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Enqueue a thumbnail-generation job. Body is base64 PNG bytes captured from the composition canvas.',
  })
  @ApiResponse({ status: 202, description: 'Job enqueued' })
  @ApiResponse({ status: 404, description: 'Composition not found' })
  async uploadThumbnail(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UploadCompositionThumbnailDto,
  ): Promise<ApiSuccessResponse<{ accepted: true }>> {
    await this.compositions.enqueueThumbnail(
      orgId,
      id,
      dto.pngBytesBase64,
      this.ownershipFor(user),
    );
    return { success: true, data: { accepted: true } };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({ summary: 'Delete a composition (blocked with 409 if referenced)' })
  @ApiResponse({ status: 204, description: 'Composition deleted' })
  @ApiResponse({
    status: 409,
    description: 'Composition is referenced by one or more playlists',
  })
  async remove(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.compositions.remove(orgId, id, this.ownershipFor(user));
  }
}
