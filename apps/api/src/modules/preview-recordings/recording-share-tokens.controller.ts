import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
  OrgRole,
  type CreateShareTokenResponse,
  type PublicSharedRecording,
  type RecordingShareToken,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CreateShareTokenDto } from './dto/create-share-token.dto';
import { RecordingShareTokensService } from './recording-share-tokens.service';

/**
 * Session 8.0 Track B — JWT-gated CRUD over share tokens.
 *
 * EDITOR / ADMIN / OWNER may mint, list, and revoke tokens. The public
 * resolver (token IS the auth) lives in `ShareResolverController` below.
 *
 * Routes are mounted under `preview-recordings` to keep the surface
 * cohesive with the existing `PreviewRecordingsController`. This file
 * registers TWO controllers — one JWT-gated, one public — to keep the
 * guard list per-controller (Nest applies `@UseGuards` at the class
 * level uniformly to every method, so splitting is the cleanest way
 * to leave the public endpoint guard-free).
 */
@Controller('preview-recordings')
@ApiTags('Live Preview Share Tokens')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class ShareTokensCrudController {
  constructor(private readonly service: RecordingShareTokensService) {}

  @Post(':id/share-tokens')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Mint a public share token for a recording' })
  @ApiResponse({ status: 201, description: 'Share token created' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateShareTokenDto,
  ): Promise<ApiSuccessResponse<CreateShareTokenResponse>> {
    const data = await this.service.create(
      orgId,
      id,
      user.id,
      dto.ttlSeconds,
    );
    return { success: true, data };
  }

  @Get(':id/share-tokens')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'List active share tokens for a recording' })
  async list(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<RecordingShareToken[]>> {
    const data = await this.service.list(orgId, id);
    return { success: true, data };
  }

  @Delete('share-tokens/:tokenId')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke a share token' })
  async revoke(
    @Org() orgId: string,
    @Param('tokenId', ParseUUIDPipe) tokenId: string,
  ): Promise<void> {
    await this.service.revoke(orgId, tokenId);
  }
}

/**
 * Session 8.0 Track B — public token resolver. NO guards: the token in
 * the path IS the auth. Every invalid case (missing / revoked / expired
 * / recording-not-ready) returns the same 404 so the API never reveals
 * whether a given token existed.
 */
@Controller('preview-recordings/share')
@ApiTags('Live Preview Public Share')
export class ShareResolverController {
  constructor(private readonly service: RecordingShareTokensService) {}

  @Get(':token')
  @ApiOperation({
    summary:
      'Public resolve — returns recording metadata + presigned playback URL',
  })
  @ApiResponse({ status: 200, description: 'Token resolved' })
  @ApiResponse({
    status: 404,
    description: 'Token missing, revoked, expired, or recording not ready',
  })
  async resolve(
    @Param('token') token: string,
  ): Promise<ApiSuccessResponse<PublicSharedRecording>> {
    const data = await this.service.resolve(token);
    return { success: true, data };
  }
}
