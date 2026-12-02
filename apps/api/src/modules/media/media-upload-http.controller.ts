import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { OrgRole, type ApiSuccessResponse, type MediaUploadCapabilities, type MediaUploadGrantSnapshot } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CompleteMediaUploadGrantDto } from './dto/complete-media-upload-grant.dto';
import { MediaUploadCapabilitiesResponseDto } from './dto/media-upload-capabilities-response.dto';
import { MediaUploadGrantResponseDto } from './dto/media-upload-grant-response.dto';
import { MediaUploadHttpService } from './services/media-upload-http.service';

@Controller('media/upload-grants')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
@ApiTags('Media')
@ApiBearerAuth('bearer')
@ApiHeader({ name: 'X-Org-Id', required: false, description: 'Active workspace UUID' })
export class MediaUploadHttpController {
  constructor(private readonly uploads: MediaUploadHttpService) {}

  @Get('capabilities')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read controlled HTTP image-upload availability before reserving capacity' })
  @ApiResponse({ status: 200, type: MediaUploadCapabilitiesResponseDto })
  capabilities(): ApiSuccessResponse<MediaUploadCapabilities> { return { success: true, data: this.uploads.capabilities() }; }

  @Post(':id/start') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Prepare the original owned multipart identity once' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  async start(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.uploads.start({ orgId, userId: user.id }, id) };
  }
  @Post(':id/recover') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Read-only recovery of the original acknowledged empty creation' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  async recover(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.uploads.start({ orgId, userId: user.id }, id, true) };
  }
  @Patch(':id/chunks/:operationId/:offset')
  @ApiConsumes('application/octet-stream')
  @ApiHeader({ name: 'Content-Length', required: true, description: 'Exact fixed part or final remainder length; no transfer/content encoding' })
  @ApiOperation({ summary: 'Append one bounded part under a stable caller operation and exact acknowledged offset' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  async append(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string,
    @Param('operationId', new ParseUUIDPipe({ version: '4' })) operationId: string,
    @Param('offset', ParseIntPipe) offset: number, @Req() request: Request): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.uploads.append({ orgId, userId: user.id }, id, operationId.toLowerCase(), offset, request) };
  }
  @Post(':id/complete') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete once and verify the original controlled source' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  async complete(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: CompleteMediaUploadGrantDto): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.uploads.complete({ orgId, userId: user.id }, id, body.operationId) };
  }
  @Post(':id/adopt') @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Adopt the verified private copy as one stable library entry' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  async adopt(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.uploads.adopt({ orgId, userId: user.id }, id) };
  }
}
