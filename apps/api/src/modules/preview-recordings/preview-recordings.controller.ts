import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  type InitMultipartRecordingResponse,
  OrgRole,
  type PreviewRecording,
  type PreviewRecordingPlaybackUrl,
  type CreatePendingPreviewRecordingResponse,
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
import { PaginationDto } from '../../common/dto/pagination.dto';
import { AbortMultipartRecordingDto } from './dto/abort-multipart-recording.dto';
import { CompleteMultipartRecordingDto } from './dto/complete-multipart-recording.dto';
import { CreatePendingPreviewRecordingDto } from './dto/create-pending-preview-recording.dto';
import { FailPreviewRecordingDto } from './dto/fail-preview-recording.dto';
import { FinalizePreviewRecordingDto } from './dto/finalize-preview-recording.dto';
import { InitMultipartRecordingDto } from './dto/init-multipart-recording.dto';
import { PreviewRecordingsService } from './preview-recordings.service';

@Controller('preview-recordings')
@ApiTags('Live Preview Recordings')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class PreviewRecordingsController {
  constructor(private readonly service: PreviewRecordingsService) {}

  @Post()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @UseGuards(LimitsGuard)
  @CheckLimit('previewRecordings')
  @ApiOperation({ summary: 'Authorize an exact-size captured WebM upload and create its pending row' })
  @ApiResponse({ status: 201, description: 'Pending recording created' })
  async createPending(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePendingPreviewRecordingDto,
  ): Promise<ApiSuccessResponse<CreatePendingPreviewRecordingResponse>> {
    const result = await this.service.createPending(orgId, user.id, dto);
    return { success: true, data: result };
  }

  /**
   * Session 8.1 Track B — chunked / resumable upload init.
   *
   * Inserts a `pending_upload` row, asks S3 to start a multipart upload,
   * and returns one presigned PUT URL per part. The browser PUTs each
   * part to its URL, captures the per-part `ETag` response header, then
   * calls `multipart-complete` with the assembled list.
   */
  @Post('multipart-init')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @UseGuards(LimitsGuard)
  @CheckLimit('previewRecordings')
  @ApiOperation({
    summary:
      'Init a chunked / resumable upload (multipart). Returns one presigned' +
      ' PUT URL per part, the S3 uploadId, and the agreed part size.',
  })
  @ApiResponse({ status: 201, description: 'Multipart upload initialised' })
  @ApiResponse({ status: 400, description: 'Bad part size or part count' })
  async initMultipart(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: InitMultipartRecordingDto,
  ): Promise<ApiSuccessResponse<InitMultipartRecordingResponse>> {
    const result = await this.service.initMultipartUpload(orgId, user.id, dto);
    return { success: true, data: result };
  }

  /**
   * Session 8.1 Track B — chunked upload complete. Calls
   * `CompleteMultipartUpload` against S3, transitions the row from
   * `pending_upload` → `processing`, and enqueues post-processing jobs
   * (thumbnail today; HLS once Track A's queue symbol lands).
   */
  @Post(':id/multipart-complete')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @HttpCode(200)
  @ApiOperation({
    summary: 'Complete a chunked upload (multipart) — server merges parts in S3',
  })
  @ApiResponse({ status: 200, description: 'Upload completed; row is now processing' })
  @ApiResponse({ status: 409, description: 'Row is not in pending_upload' })
  async completeMultipart(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteMultipartRecordingDto,
  ): Promise<ApiSuccessResponse<PreviewRecording>> {
    const data = await this.service.completeMultipartUpload(
      orgId,
      id,
      dto.uploadId,
      dto.parts,
    );
    return { success: true, data };
  }

  /**
   * Session 8.1 Track B — chunked upload abort. Releases every S3 part
   * buffered so far AND deletes the row. Idempotent — a stale uploadId
   * still resolves with 204 so client cleanup never errors out.
   */
  @Post(':id/multipart-abort')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @HttpCode(204)
  @ApiOperation({ summary: 'Abort a chunked upload (multipart) — releases S3 parts + deletes row' })
  @ApiResponse({ status: 204, description: 'Upload aborted; row deleted' })
  async abortMultipart(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AbortMultipartRecordingDto,
  ): Promise<void> {
    await this.service.abortMultipartUpload(orgId, id, dto.uploadId);
  }

  @Post(':id/finalize')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark a recording as ready after upload completes' })
  async finalize(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FinalizePreviewRecordingDto,
  ): Promise<ApiSuccessResponse<PreviewRecording>> {
    const data = await this.service.finalize(orgId, id, dto);
    return { success: true, data };
  }

  @Post(':id/fail')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR)
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark a recording as failed (upload error)' })
  async markFailed(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FailPreviewRecordingDto,
  ): Promise<void> {
    await this.service.markFailed(orgId, id, dto.reason);
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'List recordings for the active organization' })
  async list(
    @Org() orgId: string,
    @Query() query: PaginationDto,
  ): Promise<ApiSuccessResponse<PreviewRecording[]> & { meta: unknown }> {
    const result = await this.service.list(orgId, {
      page: query.page,
      pageSize: query.pageSize,
    });
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Get a recording by id' })
  async get(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<PreviewRecording>> {
    const data = await this.service.findById(orgId, id);
    return { success: true, data };
  }

  @Get(':id/playback-url')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({ summary: 'Issue a presigned playback URL for the recording' })
  async getPlaybackUrl(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<PreviewRecordingPlaybackUrl>> {
    const data = await this.service.getPlaybackUrl(orgId, id);
    return { success: true, data };
  }

  /**
   * Session 8.0 Track A — presigned GET URL for the recording's first-frame
   * JPEG thumbnail. Returns `data: null` when the worker hasn't extracted
   * one yet (the row's `thumbnail_storage_key` is NULL); the UI uses the
   * absence to render a generic `<Video />` icon fallback.
   */
  @Get(':id/thumbnail-url')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary: 'Issue a presigned thumbnail URL (or null) for the recording',
  })
  async getThumbnailUrl(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApiSuccessResponse<PreviewRecordingPlaybackUrl | null>> {
    const data = await this.service.getThumbnailUrl(orgId, id);
    return { success: true, data };
  }

  /**
   * Session 8.1 Track A — 302 redirect to a 1h-presigned URL for the
   * HLS `master.m3u8` of the recording's transcoded ladder.
   *
   * Returns 302 → presigned S3 URL when `transcode_status='succeeded'`.
   * Returns 409 `TRANSCODE_NOT_READY` when the transcode is pending,
   * processing, failed, or never enqueued (NULL).
   *
   * Mirrors the `media.controller.ts` `:id/manifest.m3u8` pattern so a
   * CDN cache config can treat both pipelines identically. JWT-gated
   * + org-scoped via the class-level `JwtAuthGuard + TenantGuard +
   * RolesGuard` triple — same as `getPlaybackUrl`.
   */
  @Get(':id/manifest.m3u8')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.VIEWER)
  @ApiOperation({
    summary:
      'Redirect to a presigned URL for the HLS master.m3u8 of a recording',
  })
  @ApiResponse({ status: 302, description: 'Redirect to presigned manifest URL' })
  @ApiResponse({
    status: 409,
    description:
      'TRANSCODE_NOT_READY — transcode is pending/processing/failed/null',
  })
  @ApiResponse({ status: 404, description: 'Recording not found' })
  async getManifest(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const presigned = await this.service.getManifestUrl(orgId, id);
    res.redirect(HttpStatus.FOUND, presigned);
  }

  @Delete(':id')
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a recording (S3 + row)' })
  async remove(
    @Org() orgId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.service.remove(orgId, id);
  }
}
