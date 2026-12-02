import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { OrgRole, type ApiSuccessResponse, type MediaUploadGrantSnapshot } from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AUTH_THROTTLE } from '../auth/auth.constants';
import { ReserveMediaUploadGrantDto } from './dto/reserve-media-upload-grant.dto';
import { MediaUploadGrantResponseDto } from './dto/media-upload-grant-response.dto';
import { MediaUploadGrantsService } from './services/media-upload-grants.service';
import { MediaUploadHttpService } from './services/media-upload-http.service';

@Controller('media/upload-grants')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Throttle(AUTH_THROTTLE)
@ApiTags('Media')
@ApiBearerAuth('bearer')
@ApiHeader({ name: 'X-Org-Id', required: false, description: 'Active workspace UUID' })
export class MediaUploadGrantsController {
  constructor(private readonly grants: MediaUploadGrantsService, private readonly uploads: MediaUploadHttpService) {}

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Reserve one stable upload intent and capacity; no transport URL is issued' })
  @ApiResponse({ status: 201, type: MediaUploadGrantResponseDto })
  @ApiResponse({ status: 200, description: 'Original nonce replay, including terminal state', type: MediaUploadGrantResponseDto })
  @ApiResponse({ status: 409, description: 'Nonce input conflict or transaction busy' })
  async reserve(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Body() body: ReserveMediaUploadGrantDto, @Res({ passthrough: true }) response: Response): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    const result = await this.grants.reserve({ orgId, userId: user.id }, body);
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return { success: true, data: result.grant };
  }

  @Get('by-nonce/:nonce')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Recover upload preparation identity after an uncertain create response' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  @ApiResponse({ status: 404, description: 'Unknown or inaccessible original nonce' })
  async byNonce(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('nonce', new ParseUUIDPipe({ version: '4' })) clientNonce: string): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.grants.read({ orgId, userId: user.id }, { clientNonce }) };
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read a creator-scoped upload preparation without exposing storage authority' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  async read(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.grants.read({ orgId, userId: user.id }, { id }) };
  }

  @Post(':id/cancel')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request cancellation and retire confirmed idle transport; capacity stays held through durable cleanup' })
  @ApiResponse({ status: 200, type: MediaUploadGrantResponseDto })
  @ApiResponse({ status: 409, description: 'Ownership changed; capacity retained' })
  @ApiResponse({ status: 503, description: 'Cancellation or retirement outcome is unconfirmed; recover the same grant' })
  async cancel(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaUploadGrantSnapshot>> {
    return { success: true, data: await this.uploads.cancel({ orgId, userId: user.id }, id) };
  }
}
