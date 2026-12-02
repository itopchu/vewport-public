import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  OrgRole,
  type MediaAsset as MediaAssetDTO,
  type PresignedUploadResponse,
  type StorageUsage,
  type MediaUploadStatus,
  SystemRole,
} from '@vewport/shared-types';
import { CheckLimit } from '../../common/decorators/check-limit.decorator';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DualAuthGuard } from '../../common/guards/dual-auth.guard';
import { LimitsGuard } from '../../common/guards/limits.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AUTH_THROTTLE } from '../auth/auth.constants';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { CreateEmbedDto } from './dto/create-embed.dto';
import { CreateStreamDto } from './dto/create-stream.dto';
import { ListMediaQueryDto } from './dto/list-media-query.dto';
import {
  PaginatedMediaResponseDto,
  SignedMediaUrlsResponseDto,
  StorageUsageResponseDto,
  toMediaAssetResponse,
} from './dto/media-response.dto';
import { MoveMediaDto } from './dto/move-media.dto';
import { PresignedUploadDto } from './dto/presigned-upload.dto';
import { StreamConnectionResponseDto } from './dto/stream-connection-response.dto';
import { UpdateMediaDto } from './dto/update-media.dto';
import { UpdateStreamDto } from './dto/update-stream.dto';
import { UploadMediaDto } from './dto/upload-media.dto';
import { MediaService, type MediaOwnershipScope } from './media.service';
import { MediaUploadStatusResponseDto } from './dto/media-upload-status-response.dto';
import {
  DEFAULT_MEDIA_SIGN_TTL_SECONDS,
  MediaUrlSigner,
} from './services/media-url-signer.service';

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

@Controller('media')
@ApiTags('Media')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly signer: MediaUrlSigner,
  ) {}

  /**
   * Build the per-client ownership scope from a `CurrentUser`. SUPER_ADMIN
   * bypasses the uploader filter so the platform owner can see every
   * client's content (regulatory requirement).
   */
  private ownershipFor(user: AuthenticatedUser): MediaOwnershipScope {
    return {
      userId: user.id,
      isSuperAdmin: user.systemRole === SystemRole.SUPER_ADMIN,
    };
  }

  @Post('upload')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  // Bulk-ingestion override: a 60-file drag-drop fires 60 sequential uploads,
  // which trips the global 100/60s throttle. Authenticated, role-gated, and
  // storage-quota-bounded, so a far higher per-route ceiling is safe here.
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @UseGuards(LimitsGuard)
  @CheckLimit('storageBytes', { incomingSizeHeader: 'content-length' })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }),
  )
  @ApiOperation({ summary: 'Upload a new media asset (image or video)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        tags: { type: 'string', description: 'Comma-separated tag list' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Asset created; processing started' })
  @ApiResponse({ status: 200, description: 'Existing asset returned (idempotent re-upload)' })
  @ApiResponse({ status: 403, description: 'STORAGE_QUOTA_EXCEEDED' })
  async upload(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadMediaDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiSuccessResponse<MediaAssetDTO> & { duplicate: boolean }> {
    const result = await this.media.create(orgId, user.id, file, dto.tags);
    res.status(result.duplicate ? HttpStatus.OK : HttpStatus.CREATED);
    const signed = await this.signer.signAsset(result.asset);
    return {
      success: true,
      data: toMediaAssetResponse(result.asset, signed),
      duplicate: result.duplicate,
    };
  }

  // ── Track B (Session 6.3) — Presigned S3 direct uploads (≥ 200 MB) ──
  @Post('presigned-upload')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Request a presigned S3 URL for a direct browser upload (≥ 200 MB files)',
  })
  @ApiResponse({
    status: 201,
    description:
      'Presigned PUT URL + pending_upload row id. Client must PUT the bytes then call POST /media/:id/finalize.',
  })
  @ApiResponse({ status: 400, description: 'MEDIA_INVALID_MIME or MEDIA_FILE_TOO_LARGE' })
  @ApiResponse({ status: 403, description: 'STORAGE_QUOTA_EXCEEDED' })
  async presignedUpload(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PresignedUploadDto,
  ): Promise<ApiSuccessResponse<PresignedUploadResponse>> {
    const result = await this.media.createPendingUpload(orgId, user.id, dto);
    return {
      success: true,
      data: {
        uploadUrl: result.uploadUrl,
        contentType: result.asset.mimeType,
        mediaId: result.asset.id,
        // A pending_upload row always has a storage key (set at sign time);
        // the `?? ''` only satisfies the now-nullable column type.
        objectKey: result.asset.storageKey ?? '',
        expiresAt: result.expiresAt.toISOString(),
        maxBytes: dto.size,
      },
    };
  }

  @Post(':id/finalize')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Finalize a presigned upload — verifies the object is in S3 and enqueues processing',
  })
  @ApiResponse({ status: 200, description: 'Asset moved to processing' })
  @ApiResponse({ status: 404, description: 'Asset not found in this organization' })
  @ApiResponse({ status: 409, description: 'ALREADY_FINALIZED or UPLOAD_NOT_FOUND' })
  async finalize(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<MediaAssetDTO>> {
    const asset = await this.media.finalizePendingUpload(
      orgId,
      id,
      this.ownershipFor(user),
    );
    const signed = await this.signer.signAsset(asset);
    return { success: true, data: toMediaAssetResponse(asset, signed) };
  }

  // ── Durable direct-upload status and recovery ──
  @Get(':id/upload-status')
  @ApiOperation({ summary: 'Read durable direct-upload state without exposing storage keys or receipt metadata' })
  @ApiResponse({ status: 200, type: MediaUploadStatusResponseDto })
  @ApiResponse({ status: 404, description: 'Unknown or inaccessible media entry' })
  async uploadStatus(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaUploadStatus>> {
    return { success: true, data: await this.media.getUploadStatus(orgId, id, this.ownershipFor(user)) };
  }

  @Post(':id/recover-upload')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Recover an acknowledged verified copy by readback and atomic adoption; never copy again' })
  @ApiResponse({ status: 200, description: 'Verified upload adopted or already adopted protected content returned' })
  @ApiResponse({ status: 404, description: 'Unknown or inaccessible media entry' })
  @ApiResponse({ status: 409, description: 'Copy unconfirmed, changed, missing or recovery currently busy; ownership retained' })
  async recoverUpload(@Org() orgId: string, @CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<ApiSuccessResponse<MediaAssetDTO>> {
    const asset = await this.media.recoverPendingUpload(orgId, id, this.ownershipFor(user));
    return { success: true, data: toMediaAssetResponse(asset, await this.signer.signAsset(asset)) };
  }

  // ── External embeds (YouTube / Vimeo / generic webpage) ──
  //
  // Creates an EMBED media asset from a URL — no bytes uploaded, no bucket
  // object, no quota charge, no worker job. The asset is framed by a
  // sandboxed iframe at render time (ZERO egress; we do NOT proxy). The
  // response is NOT signed: an embed's `url` is the external URL, not a
  // private-bucket key.
  @Post('embed')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary: 'Create an embed media asset from an external URL (YouTube / Vimeo / webpage)',
  })
  @ApiResponse({ status: 201, description: 'Embed asset created' })
  @ApiResponse({ status: 400, description: 'URL is not a valid http(s) embed URL' })
  async createEmbed(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateEmbedDto,
  ): Promise<ApiSuccessResponse<MediaAssetDTO>> {
    const asset = await this.media.createEmbed(orgId, user.id, dto);
    return { success: true, data: toMediaAssetResponse(asset) };
  }

  // ── Office / slide-deck import (P1b) ──
  //
  // Ingest a .pptx/.ppt/.odp/.pdf as a DOCUMENT source and queue an
  // office-convert job (dark until a converter service is online): the worker
  // renders per-page IMAGE media + a Playlist of single-image Compositions and
  // links `derivedPlaylistId`. The response is the source row (status
  // `processing`); the client polls it until READY to find the deck playlist.
  @Post('office')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @CheckLimit('storageBytes', { incomingSizeHeader: 'content-length' })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }),
  )
  @ApiOperation({
    summary:
      'Import a slide deck (.pptx/.ppt/.odp) or PDF — rendered per-page into a playlist',
  })
  @ApiResponse({ status: 201, description: 'Deck source created; conversion queued' })
  @ApiResponse({ status: 400, description: 'Unsupported file type' })
  @ApiResponse({ status: 403, description: 'STORAGE_QUOTA_EXCEEDED' })
  async importOffice(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ApiSuccessResponse<MediaAssetDTO> & { duplicate: boolean }> {
    const result = await this.media.createOfficeDocument(orgId, user.id, file);
    return {
      success: true,
      data: toMediaAssetResponse(result.asset),
      duplicate: result.duplicate,
    };
  }

  // ── External video streams (HLS / progressive file, optional auth) ──
  //
  // Creates a STREAM media asset played in a real <video> (hls.js / native
  // HLS, or a progressive file). Like an embed: no bytes, no bucket object,
  // no quota charge, no worker job. When auth is configured a separate
  // ENCRYPTED stream_connections row is created. The response carries the
  // asset + a secret-free connection view — the write-only `secret` is NEVER
  // echoed back. Throttled like other write-sensitive endpoints.
  @Post('streams')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Create an external video stream asset (HLS / progressive file), optionally authenticated',
  })
  @ApiResponse({ status: 201, description: 'Stream asset created' })
  @ApiResponse({
    status: 400,
    description:
      'Invalid URL, unsupported protocol (needs a restream gateway), or reserved auth type',
  })
  async createStream(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateStreamDto,
  ): Promise<
    ApiSuccessResponse<{
      asset: MediaAssetDTO;
      connection: StreamConnectionResponseDto | null;
    }>
  > {
    const { asset, connection } = await this.media.createStream(orgId, user.id, dto);
    return {
      success: true,
      data: {
        asset: toMediaAssetResponse(asset),
        connection: connection ? StreamConnectionResponseDto.from(connection) : null,
      },
    };
  }

  @Patch('streams/:id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Update an external video stream asset and its auth connection' })
  @ApiResponse({ status: 200, description: 'Stream updated' })
  @ApiResponse({ status: 404, description: 'Stream not found in this organization' })
  async updateStream(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateStreamDto,
  ): Promise<
    ApiSuccessResponse<{
      asset: MediaAssetDTO;
      connection: StreamConnectionResponseDto | null;
    }>
  > {
    const { asset, connection } = await this.media.updateStream(
      orgId,
      id,
      dto,
      this.ownershipFor(user),
    );
    return {
      success: true,
      data: {
        asset: toMediaAssetResponse(asset),
        connection: connection ? StreamConnectionResponseDto.from(connection) : null,
      },
    };
  }

  @Get('streams/:id/connection')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      "Get a stream asset's auth-connection view (never includes the secret — only hasSecret + a masked hint)",
  })
  @ApiResponse({ status: 200, description: 'Connection view (or null when none configured)' })
  @ApiResponse({ status: 404, description: 'Stream not found in this organization' })
  async getStreamConnection(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<StreamConnectionResponseDto | null>> {
    // findOne enforces tenant + ownership (404 on a foreign asset) before
    // we read the connection row.
    await this.media.findOne(orgId, id, this.ownershipFor(user));
    const connection = await this.media.getStreamConnection(orgId, id);
    return {
      success: true,
      data: connection ? StreamConnectionResponseDto.from(connection) : null,
    };
  }

  @Delete('streams/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Delete a stream asset and its auth connection (connection cascades)',
  })
  @ApiResponse({ status: 204, description: 'Stream deleted' })
  async removeStream(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    // Reuse the standard media delete — the stream_connections FK cascades.
    await this.media.remove(orgId, id, this.ownershipFor(user));
  }

  @Get()
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'List media assets (keyset paged). Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Assets returned', type: PaginatedMediaResponseDto })
  async list(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListMediaQueryDto,
  ): Promise<ApiSuccessResponse<{
    data: MediaAssetDTO[];
    meta: { nextCursor: string | null; hasMore: boolean; pageSize: number };
  }>> {
    const page = await this.media.findAll(orgId, query, this.ownershipFor(user));
    const data = await Promise.all(
      page.data.map(async (asset) => {
        const signed = await this.signer.signAsset(asset);
        return toMediaAssetResponse(asset, signed);
      }),
    );
    return {
      success: true,
      data: {
        data,
        meta: {
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
          pageSize: page.pageSize,
        },
      },
    };
  }

  @Get('usage')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get storage usage for the active organization' })
  @ApiResponse({ status: 200, description: 'Storage usage', type: StorageUsageResponseDto })
  async usage(@Org() orgId: string): Promise<ApiSuccessResponse<StorageUsage>> {
    const usage = await this.media.getUsage(orgId);
    return { success: true, data: usage };
  }

  @Get(':id')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Get a single media asset. Accepts either JWT bearer or X-API-Key.',
  })
  @ApiResponse({ status: 200, description: 'Asset returned' })
  @ApiResponse({ status: 404, description: 'Not found' })
  async findOne(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<MediaAssetDTO>> {
    const asset = await this.media.findOne(orgId, id, this.ownershipFor(user));
    const signed = await this.signer.signAsset(asset);
    return { success: true, data: toMediaAssetResponse(asset, signed) };
  }

  // ── Explicit signed-URL refresh ───────────────────────────────
  //
  // The dashboard / designer / player call this when an embedded URL is
  // about to expire and they want a new one without re-pulling the
  // entire asset record. Same auth as list/findOne; same TTL.
  @Get(':id/url')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      "Issue fresh short-lived presigned GET URLs for the asset's main object, its thumbnail, and its optimized webp/avif variants (each when present).",
  })
  @ApiResponse({
    status: 200,
    description: 'Signed URLs returned',
    type: SignedMediaUrlsResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Not found' })
  async getSignedUrl(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<SignedMediaUrlsResponseDto>> {
    const asset = await this.media.findOne(orgId, id, this.ownershipFor(user));
    const result = await this.signer.signMainAndThumbnail(asset);
    return { success: true, data: result };
  }

  // ── HLS manifest with inline rewriting ───────────────────────
  //
  // Pre-bucket-lockdown this endpoint 302-redirected to a presigned
  // master.m3u8 on S3. That stopped working when the bucket went
  // private, because the master references variant playlists by
  // relative URI — those would hit S3 unsigned and 403.
  //
  // The new shape: read the master server-side, rewrite each variant
  // URI to point back at this API (`/v1/media/:id/playlist?key=...`),
  // and serve the rewritten text directly. The player follows each
  // variant URI back to us; we then rewrite its segment URIs as
  // presigned S3 URLs via `getVariantPlaylist`.
  @Get(':id/manifest.m3u8')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Return the HLS master.m3u8 with variant URIs rewritten to authenticated callbacks. ' +
      'Accepts either JWT bearer or X-API-Key (player).',
  })
  @ApiResponse({ status: 200, description: 'Rewritten master playlist (text/vnd.apple.mpegurl)' })
  @ApiResponse({
    status: 409,
    description: 'TRANSCODE_NOT_READY — transcode is pending/processing/failed/skipped',
  })
  @ApiResponse({ status: 404, description: 'Asset not found' })
  async getManifest(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const asset = await this.media.findOne(orgId, id, this.ownershipFor(user));
    if (asset.transcodeStatus !== 'succeeded' || !asset.hlsManifestKey) {
      throw new ConflictException({
        code: 'TRANSCODE_NOT_READY',
        status: asset.transcodeStatus,
        message:
          'Video transcode is ' + asset.transcodeStatus + ' — no manifest available',
      });
    }
    const rewritten = await this.signer.rewriteMasterManifest(
      asset.hlsManifestKey,
      (variantKey) =>
        // Relative path resolves against the master URL, which the
        // player keeps as `/v1/media/:id/manifest.m3u8`. The key
        // travels as a URL-safe base64 string so segment delimiters
        // don't escape the query parameter.
        'playlist?key=' + encodeURIComponent(variantKey),
    );
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store');
    res.send(rewritten);
  }

  // ── HLS variant playlist with inline-signed segments ─────────
  //
  // The `?key=` parameter is attacker-controllable so we MUST verify
  // it belongs to this asset before fetching from S3 — otherwise the
  // endpoint becomes a tenant-bypass: any logged-in user could read
  // any bucket key by guessing a path. `signer.keyBelongsToAsset()`
  // enforces the (asset directory) + (allow-listed extensions) rule.
  @Get(':id/playlist')
  @UseGuards(DualAuthGuard, TenantGuard, RolesGuard)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Return a rewritten HLS variant playlist for an asset. ' +
      'Segment URIs inside the response are short-lived presigned S3 GETs.',
  })
  @ApiResponse({ status: 200, description: 'Rewritten variant playlist (text/vnd.apple.mpegurl)' })
  @ApiResponse({ status: 403, description: 'Variant key does not belong to this asset' })
  @ApiResponse({ status: 404, description: 'Asset not found' })
  async getVariantPlaylist(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('key') variantKey: string,
    @Res() res: Response,
  ): Promise<void> {
    if (typeof variantKey !== 'string' || variantKey.length === 0) {
      throw new ForbiddenException('VARIANT_KEY_REQUIRED');
    }
    const asset = await this.media.findOne(orgId, id, this.ownershipFor(user));
    if (!this.signer.keyBelongsToAsset(variantKey, asset)) {
      throw new ForbiddenException('VARIANT_KEY_NOT_ALLOWED');
    }
    const rewritten = await this.signer.rewriteVariantPlaylist(
      variantKey,
      DEFAULT_MEDIA_SIGN_TTL_SECONDS,
    );
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    res.setHeader('Cache-Control', 'no-store');
    res.send(rewritten);
  }

  // ── Move a file-entry into a folder (RFC §6.2 / §9) ──
  //
  // Relocates the asset to `folderId` (null ⇒ org root). No bytes are moved
  // (keys are content-addressed); on a name collision at the destination the
  // file name auto-suffixes. The more-specific `:id/move` route is declared
  // before `:id` so it is never swallowed by the bare PATCH.
  @Patch(':id/move')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({
    summary:
      'Move a media asset into a folder (folderId=null moves it to the org root)',
  })
  @ApiResponse({ status: 200, description: 'Asset moved' })
  @ApiResponse({ status: 404, description: 'Asset or destination folder not found in this organization' })
  async move(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: MoveMediaDto,
  ): Promise<ApiSuccessResponse<MediaAssetDTO>> {
    const asset = await this.media.move(
      orgId,
      id,
      dto.folderId,
      this.ownershipFor(user),
    );
    const signed = await this.signer.signAsset(asset);
    return { success: true, data: toMediaAssetResponse(asset, signed) };
  }

  @Patch(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Rename or retag a media asset' })
  @ApiResponse({ status: 200, description: 'Asset updated' })
  async update(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateMediaDto,
  ): Promise<ApiSuccessResponse<MediaAssetDTO>> {
    const asset = await this.media.update(orgId, id, dto, this.ownershipFor(user));
    const signed = await this.signer.signAsset(asset);
    return { success: true, data: toMediaAssetResponse(asset, signed) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @ApiOperation({ summary: 'Delete a media asset (and its thumbnail)' })
  @ApiResponse({ status: 204, description: 'Asset deleted' })
  async remove(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.media.remove(orgId, id, this.ownershipFor(user));
  }

  // ── Track B (Session 6.8) — Operator-initiated re-optimization ──
  @Post(':id/reprocess')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Re-enqueue media optimization (operator)' })
  @ApiResponse({ status: 202, description: 'Reprocess job accepted' })
  @ApiResponse({ status: 404, description: 'Asset not found in this organization' })
  async reprocess(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<{ jobId: string }>> {
    const result = await this.media.reprocess(
      orgId,
      id,
      user.id,
      this.ownershipFor(user),
    );
    return { success: true, data: result };
  }
}
