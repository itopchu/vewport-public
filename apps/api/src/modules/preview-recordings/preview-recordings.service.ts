import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { LessThan, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import type {
  CreatePendingPreviewRecordingDto,
  CreatePendingPreviewRecordingResponse,
  FinalizePreviewRecordingDto,
  InitMultipartRecordingDto,
  InitMultipartRecordingResponse,
  MultipartRecordingPart,
  PaginatedResult,
  PreviewRecording as PreviewRecordingDto,
  PreviewRecordingPlaybackUrl,
  PreviewRecordingSource,
} from '@vewport/shared-types';
import { OrgPlan } from '@vewport/shared-types';
import { PreviewRecording } from './entities/preview-recording.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { RecordingRetentionPolicy } from './recording-retention-policy';
import { effectiveLimitsFor } from '../organizations/organizations.service';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import { MEDIA_STORAGE } from '../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../workers/storage/media-storage.interface';
import {
  PREVIEW_RECORDING_THUMBNAIL_JOB_NAME,
  PREVIEW_RECORDING_THUMBNAIL_QUEUE,
  type PreviewRecordingThumbnailJobData,
} from '../../workers/preview-recording-thumbnail.constants';
import {
  PREVIEW_RECORDING_HLS_JOB_NAME,
  PREVIEW_RECORDING_HLS_QUEUE,
  type PreviewRecordingHlsJobData,
} from '../../workers/preview-recording-hls.constants';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

const UPLOAD_URL_TTL_SEC = 900;
const PLAYBACK_URL_TTL_SEC = 3600;
/**
 * Session 8.1 Track A — TTL for the `/manifest.m3u8` 302 redirect.
 * Matches the `media.controller.ts` MANIFEST_PRESIGN_TTL_SECONDS
 * constant so a CDN cache config can treat both pipelines the same.
 */
const MANIFEST_PRESIGN_TTL_SEC = 3600;
const DEFAULT_MIME_TYPE = 'video/webm';

/**
 * Session 8.1 Track B — defaults for the chunked / resumable upload
 * flow. Mirrors `media`'s phase-6.3 settings:
 *   - 8 MiB part size: small enough that retrying one part after a
 *     blip on a residential connection is cheap; large enough that an
 *     hour-long capture (~ 4 GB) fits inside S3's 10,000-part cap with
 *     room to spare.
 *   - 1 hour part-URL TTL: matches the single-PUT presign TTL, and is
 *     comfortably larger than the worst-case time to upload a single
 *     8 MiB part on a 1 Mbps uplink (~ 70 s).
 *   - 1 GiB minimum total size: refuses to issue multipart for blobs
 *     small enough that the round-trip overhead outweighs the resume
 *     benefit. The web uploader gates on a higher 200 MB threshold so
 *     this is a hard floor, not a typical case.
 */
const MULTIPART_DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const MULTIPART_PART_URL_TTL_SEC = 3600;
const MULTIPART_MIN_PART_SIZE = 5 * 1024 * 1024;
const MULTIPART_MAX_PARTS = 10_000;

/**
 * Session 7.3 Track A — server-side recording library.
 *
 * Lifecycle:
 *   1. `createPending(orgId, userId, dto)` issues a presigned PUT URL
 *      and a row with `status='pending'`. The browser PUTs the assembled
 *      `MediaRecorder` blob directly to S3.
 *   2. `finalize(orgId, id, dto)` flips the row to `'ready'` after the
 *      browser confirms a successful upload. Authoritative size/duration
 *      come from the browser; the api trusts the row's `storage_key`.
 *   3. `markFailed(orgId, id, reason)` marks `'failed'` so the row is
 *      visible in the library but the playback URL refuses to issue.
 *
 * Tenant isolation: every method takes `orgId` first; every query is
 * scoped by `organizationId`. Cross-org reads return NotFound, never
 * the row.
 */
@Injectable()
export class PreviewRecordingsService {
  private readonly logger = new Logger(PreviewRecordingsService.name);

  constructor(
    @InjectRepository(PreviewRecording)
    private readonly repo: Repository<PreviewRecording>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    /**
     * Session 8.0 Track A — producer-side handle for the post-finalize
     * thumbnail extractor. `@Optional()` so unit tests that hand-construct
     * the service (without a Bull connection) still work without a stub.
     * The optional path is no-op + logged when the queue isn't bound;
     * the production wiring (preview-recordings.module.ts) always binds it.
     */
    @Optional()
    @InjectQueue(PREVIEW_RECORDING_THUMBNAIL_QUEUE)
    private readonly thumbnailQueue: Queue<PreviewRecordingThumbnailJobData> | undefined =
      undefined,
    /**
     * Session 8.1 Track A — producer-side handle for the HLS ladder
     * transcode worker. Same `@Optional()` pattern as `thumbnailQueue`
     * so unit tests can hand-construct the service without binding
     * Bull. Production wiring (preview-recordings.module.ts) always
     * binds the queue; the optional path is logged + skipped at
     * runtime when missing.
     */
    @Optional()
    @InjectQueue(PREVIEW_RECORDING_HLS_QUEUE)
    private readonly hlsQueue: Queue<PreviewRecordingHlsJobData> | undefined =
      undefined,
    /**
     * Read-only handle on the `organizations` table — used by `list` /
     * `findById` to resolve the owning org's plan so the recording DTO
     * can carry an `expiresAt` / `retentionDays` (the per-plan
     * auto-deletion window). `@Optional()` so unit tests that
     * hand-construct the service with `(repo, storage)` still work;
     * the production wiring always binds it. When absent, the DTO's
     * `expiresAt` / `retentionDays` fall back to `null`.
     */
    @Optional()
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization> | undefined = undefined,
    /**
     * Per-plan retention policy — the single source of truth shared
     * with `PreviewRecordingsRetentionService` so the "auto-deletes
     * in N days" the UI shows always matches the window the eviction
     * sweeper applies. `@Optional()` for the same hand-construct
     * test path as `orgRepo`.
     */
    // `@Inject(RecordingRetentionPolicy)` is REQUIRED, not redundant: the
    // param type is the union `RecordingRetentionPolicy | undefined`, and
    // TypeScript's `emitDecoratorMetadata` emits `Object` (not the class)
    // for a union — so without an explicit token Nest cannot resolve the
    // provider and `@Optional()` silently injects `undefined`, leaving
    // every recording's `expiresAt` null. The explicit token fixes it.
    @Optional()
    @Inject(RecordingRetentionPolicy)
    private readonly retentionPolicy: RecordingRetentionPolicy | undefined =
      undefined,
    @Optional()
    @Inject(StorageUsageService)
    private readonly storageUsage: StorageUsageService | undefined = undefined,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  /**
   * Resolve the owning org's plan so a recording DTO can be stamped
   * with its retention `expiresAt`. Returns `null` when the
   * org-repo / policy deps were not injected (unit-test path) or the
   * org row could not be found — `toDto` then emits `null` expiry,
   * which the UI renders as "retention unknown" rather than crashing.
   *
   * Tenant isolation: the query is scoped by the org's own id, which
   * is itself the tenant key — there is no cross-tenant surface here.
   */
  private async resolveOrgPlan(orgId: string): Promise<OrgPlan | null> {
    if (!this.orgRepo) {
      return null;
    }
    const org = await this.orgRepo.findOne({
      where: { id: orgId },
      select: { id: true, plan: true },
    });
    return org?.plan ?? null;
  }

  /**
   * Build the {@link RetentionContext} `toDto` needs to stamp
   * `expiresAt` / `retentionDays`. Returns `undefined` when the
   * retention policy was not injected or the org plan could not be
   * resolved — `toDto` then emits `null` retention fields.
   */
  private async resolveRetentionContext(
    orgId: string,
  ): Promise<RetentionContext | undefined> {
    if (!this.retentionPolicy) {
      return undefined;
    }
    const plan = await this.resolveOrgPlan(orgId);
    if (plan === null) {
      return undefined;
    }
    return { policy: this.retentionPolicy, plan };
  }

  /** Authorize an already-captured browser Blob with an exact-length PUT. */
  async createPending(
    orgId: string,
    designerUserId: string,
    dto: CreatePendingPreviewRecordingDto,
  ): Promise<CreatePendingPreviewRecordingResponse> {
    try {
      await this.assertDirectUploadSize(orgId, dto.sizeBytes);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Recording upload admission failed', new Error('Recording upload admission failed').stack);
      throw new ServiceUnavailableException('Recording upload admission is unavailable');
    }
    const id = randomUUID();
    const storageKey = 'recordings/' + orgId + '/' + id + '.webm';
    let presignedUploadUrl: string;
    try {
      presignedUploadUrl = await this.storage.getPresignedUploadUrl(
        storageKey, DEFAULT_MIME_TYPE, dto.sizeBytes, UPLOAD_URL_TTL_SEC,
      );
    } catch {
      this.logger.error('Recording upload URL preparation failed', new Error('Recording upload URL preparation failed').stack);
      throw new InternalServerErrorException('Recording upload could not be prepared');
    }
    // Signing happens before insertion. Failed signing leaves no pending row;
    // a URL is not disclosed unless its scoped row has also been persisted.
    await this.insertPending(orgId, designerUserId, dto, id, storageKey, 'designer_preview', null);
    this.logger.log('Recording upload authorized (' + dto.sizeBytes + ' bytes)');
    return { id, presignedUploadUrl, storageKey };
  }

  /** Internal worker path: no browser URL is needed or disclosed. */
  async createScreenCapturePending(
    orgId: string,
    designerUserId: string,
    dto: Omit<CreatePendingPreviewRecordingDto, 'sizeBytes'>,
    screenId: string,
  ): Promise<Pick<CreatePendingPreviewRecordingResponse, 'id' | 'storageKey'>> {
    const id = randomUUID();
    const storageKey = 'recordings/' + orgId + '/' + id + '.webm';
    await this.insertPending(orgId, designerUserId, dto, id, storageKey, 'screen_capture', screenId);
    return { id, storageKey };
  }

  private async insertPending(
    orgId: string,
    designerUserId: string,
    dto: Omit<CreatePendingPreviewRecordingDto, 'sizeBytes'>,
    id: string,
    storageKey: string,
    source: PreviewRecordingSource,
    screenId: string | null,
  ): Promise<void> {
    const entity = this.repo.create({
      id,
      organizationId: orgId,
      designerUserId,
      name: dto.name,
      targetScreenIds: [...dto.targetScreenIds],
      startedAt: new Date(dto.startedAt),
      endedAt: null,
      durationMs: null,
      sizeBytes: null,
      mimeType: null,
      storageKey,
      source,
      screenId,
      status: 'pending',
    });
    try {
      await this.repo.save(entity);
    } catch {
      this.logger.error('Pending recording persistence failed', new Error('Pending recording persistence failed').stack);
      throw new InternalServerErrorException('Recording could not be saved');
    }
    this.logger.log('Pending recording created');
  }

  private async assertDirectUploadSize(orgId: string, sizeBytes: number): Promise<void> {
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
      throw new BadRequestException('Recording sizeBytes must be a positive safe integer');
    }
    if (!this.orgRepo || !this.storageUsage) {
      throw new ServiceUnavailableException('Recording upload admission is unavailable');
    }
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) throw new NotFoundException('Workspace not found');
    const maximumMb = effectiveLimitsFor(org, this.softwareRights).maxStorage;
    const bytesPerMb = 1024 * 1024;
    if (!Number.isFinite(maximumMb) || maximumMb < 0) {
      throw new ServiceUnavailableException('Recording storage limit is unavailable');
    }
    if (maximumMb >= Number.MAX_SAFE_INTEGER / bytesPerMb) return;
    const used = await this.storageUsage.usedBytes(orgId);
    if (!Number.isSafeInteger(used) || used < 0) {
      throw new ServiceUnavailableException('Recording storage usage is unavailable');
    }
    if (sizeBytes > maximumMb * bytesPerMb - used) {
      throw new ForbiddenException('Insufficient workspace storage for this recording');
    }
    // Point-in-time admission only. No client-declared size is persisted as
    // authoritative usage; durable cross-producer reservations are separate.
  }

  async finalize(
    orgId: string,
    id: string,
    dto: FinalizePreviewRecordingDto,
  ): Promise<PreviewRecordingDto> {
    const row = await this.findEntity(orgId, id);

    // Server-side size verification — NEVER trust the client-declared
    // `dto.sizeBytes` for quota/metering. HEAD the uploaded object: its
    // Content-Length IS the authoritative byte count (mirrors the
    // multipart-complete path). A null result means the presigned PUT never
    // landed (object absent), so the recording cannot be marked ready — a
    // client that skips the upload but calls finalize must not book a
    // free/undersized quota slot.
    const head = row.storageKey
      ? await this.storage.headObject(row.storageKey)
      : null;
    if (head === null) {
      this.logger.warn(
        'finalize rejected for ' + id +
          ' — uploaded object missing (storageKey=' + String(row.storageKey) + ')',
      );
      throw new BadRequestException(
        'Recording upload was not found in storage — cannot finalize',
      );
    }
    if (head.contentLength !== dto.sizeBytes) {
      this.logger.warn(
        'finalize: client-declared size ' + dto.sizeBytes +
          ' bytes diverges from authoritative S3 HEAD ' + head.contentLength +
          ' bytes for recording ' + id + ' — recording the HEAD size',
      );
    }

    row.endedAt = new Date();
    row.durationMs = dto.durationMs;
    row.sizeBytes = head.contentLength;
    row.mimeType = dto.mimeType;
    row.status = 'ready';
    await this.repo.save(row);
    this.logger.log(
      'finalized recording ' + id + ' (' + head.contentLength + ' bytes, ' + dto.durationMs + 'ms)',
    );

    // Session 8.0 Track A — enqueue best-effort thumbnail extraction once
    // the row is `'ready'`. Failures here are caught + logged so a queue
    // hiccup never causes finalize to throw — the recording is already
    // viewable; the thumbnail is best-effort.
    if (row.storageKey) {
      await this.enqueueThumbnailJob(orgId, id, row.storageKey);
      // Session 8.1 Track A — enqueue HLS ladder transcode immediately
      // after thumbnail. Same fire-and-log shape: failures here MUST
      // NOT bubble out of finalize, since the raw webm is already
      // viewable via the playback URL.
      await this.enqueueHlsJob(orgId, id, row.storageKey);
    } else {
      this.logger.warn(
        'finalize: skipping thumbnail + HLS enqueue for ' + id +
          ' — storageKey is null (rare race; row predates Track A)',
      );
    }

    const retention = await this.resolveRetentionContext(orgId);
    return toDto(row, retention);
  }

  /**
   * Session 8.0 Track A — fire-and-log producer for the thumbnail queue.
   * Errors are NEVER rethrown; the caller (`finalize`) treats this as a
   * side-effect that must not fail the lifecycle.
   */
  private async enqueueThumbnailJob(
    orgId: string,
    id: string,
    storageKey: string,
  ): Promise<void> {
    if (!this.thumbnailQueue) {
      this.logger.warn(
        'thumbnail queue not bound; skipping enqueue for ' + id +
          ' (this is a unit-test path; production wiring always binds the queue)',
      );
      return;
    }
    try {
      await this.thumbnailQueue.add(PREVIEW_RECORDING_THUMBNAIL_JOB_NAME, {
        recordingId: id,
        organizationId: orgId,
        storageKey,
      } satisfies PreviewRecordingThumbnailJobData);
      this.logger.log(
        'enqueued thumbnail job for recording ' + id + ' (source ' + storageKey + ')',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'thumbnail enqueue failed for ' + id + ' (' + err.message +
          '); recording remains viewable without a thumbnail',
      );
    }
  }

  /**
   * Session 8.1 Track A — fire-and-log producer for the HLS transcode
   * queue. Same shape as `enqueueThumbnailJob`: errors are NEVER
   * rethrown; the caller (`finalize`) treats this as a side-effect
   * that must not fail the lifecycle. The recording remains viewable
   * via the raw-webm playback URL until the worker drains.
   *
   * The job's `transcode_status` lifecycle is owned by the worker —
   * we do NOT pre-stamp `'pending'` here because a producer-side
   * crash between save() and add() would leak a stale `pending` row
   * that never gets a worker. Instead, the row stays NULL until the
   * worker picks it up, and the api treats NULL as "not yet ready".
   */
  private async enqueueHlsJob(
    orgId: string,
    id: string,
    storageKey: string,
  ): Promise<void> {
    if (!this.hlsQueue) {
      this.logger.warn(
        'HLS queue not bound; skipping enqueue for ' + id +
          ' (this is a unit-test path; production wiring always binds the queue)',
      );
      return;
    }
    try {
      await this.hlsQueue.add(PREVIEW_RECORDING_HLS_JOB_NAME, {
        recordingId: id,
        organizationId: orgId,
        storageKey,
      } satisfies PreviewRecordingHlsJobData);
      this.logger.log(
        'enqueued HLS transcode for recording ' + id +
          ' (source ' + storageKey + ')',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'HLS enqueue failed for ' + id + ' (' + err.message +
          '); recording remains viewable without an HLS ladder',
      );
    }
  }

  async markFailed(orgId: string, id: string, reason: string): Promise<void> {
    const row = await this.findEntity(orgId, id);
    row.status = 'failed';
    await this.repo.save(row);
    this.logger.warn('recording ' + id + ' marked failed: ' + reason);
  }

  async list(
    orgId: string,
    query: { page: number; pageSize: number },
  ): Promise<PaginatedResult<PreviewRecordingDto>> {
    const page = Math.max(1, query.page);
    const pageSize = Math.min(100, Math.max(1, query.pageSize));
    const [rows, total] = await this.repo.findAndCount({
      where: { organizationId: orgId },
      order: { startedAt: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    // One plan lookup for the whole page — every row in the page
    // belongs to the same org, so the retention window is shared.
    const retention = await this.resolveRetentionContext(orgId);
    return {
      data: rows.map((row) => toDto(row, retention)),
      meta: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    };
  }

  async findById(orgId: string, id: string): Promise<PreviewRecordingDto> {
    const row = await this.findEntity(orgId, id);
    const retention = await this.resolveRetentionContext(orgId);
    return toDto(row, retention);
  }

  async remove(orgId: string, id: string): Promise<void> {
    const row = await this.findEntity(orgId, id);
    if (row.storageKey) {
      try {
        await this.storage.deleteObject(row.storageKey);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          's3 delete failed for ' + row.storageKey + ' (continuing): ' + msg,
        );
      }
    }
    await this.repo.delete({ id, organizationId: orgId });
    this.logger.log('removed recording ' + id + ' from org ' + orgId);
  }

  async getPlaybackUrl(
    orgId: string,
    id: string,
  ): Promise<PreviewRecordingPlaybackUrl> {
    const row = await this.findEntity(orgId, id);
    if (row.status !== 'ready' || !row.storageKey) {
      throw new BadRequestException(
        'Recording is not ready for playback (status=' + row.status + ')',
      );
    }
    const url = await this.storage.getPresignedUrl(
      row.storageKey,
      PLAYBACK_URL_TTL_SEC,
    );
    return {
      url,
      expiresAt: new Date(Date.now() + PLAYBACK_URL_TTL_SEC * 1000).toISOString(),
    };
  }

  /**
   * Session 8.0 Track A — issue a presigned GET URL for the recording's
   * thumbnail JPEG, or return `null` when the worker hasn't extracted one
   * yet. The TTL matches `getPlaybackUrl` so the list-page TanStack
   * Query staleTime can stay aligned (1h).
   *
   * Returning `null` (rather than throwing) is intentional: the UI uses
   * the absence of a thumbnail to fall back to the generic `<Video />`
   * icon, which is a normal state the moment after finalize and during
   * the brief window before the worker drains.
   */
  async getThumbnailUrl(
    orgId: string,
    id: string,
  ): Promise<PreviewRecordingPlaybackUrl | null> {
    const row = await this.findEntity(orgId, id);
    if (!row.thumbnailStorageKey) {
      return null;
    }
    const url = await this.storage.getPresignedUrl(
      row.thumbnailStorageKey,
      PLAYBACK_URL_TTL_SEC,
    );
    return {
      url,
      expiresAt: new Date(Date.now() + PLAYBACK_URL_TTL_SEC * 1000).toISOString(),
    };
  }

  /**
   * Session 8.1 Track A — issue a 1h-presigned GET URL for the HLS
   * `master.m3u8` manifest, or throw `ConflictException` with a
   * `TRANSCODE_NOT_READY` payload when the worker hasn't completed
   * yet.
   *
   * The controller wraps this in a 302 redirect so the browser hits
   * S3 directly (the manifest body would otherwise need to be proxied
   * through the api on every refresh).
   *
   * The check is `transcodeStatus === 'succeeded'` (not truthiness on
   * `hlsManifestKey`) — a `failed` run can leave a stale partial
   * manifest behind whose master URL would 404 mid-stream.
   */
  async getManifestUrl(orgId: string, id: string): Promise<string> {
    const row = await this.findEntity(orgId, id);
    if (row.transcodeStatus !== 'succeeded' || !row.hlsManifestKey) {
      throw new ConflictException({
        code: 'TRANSCODE_NOT_READY',
        status: row.transcodeStatus ?? null,
        message:
          'HLS transcode is ' +
          String(row.transcodeStatus ?? 'not started') +
          ' — no manifest available',
      });
    }
    return this.storage.getPresignedUrl(
      row.hlsManifestKey,
      MANIFEST_PRESIGN_TTL_SEC,
    );
  }

  /**
   * Used by `LimitsGuard` to enforce per-plan recording caps.
   */
  async countForOrg(orgId: string): Promise<number> {
    return this.repo.count({ where: { organizationId: orgId } });
  }

  /**
   * Track C (Session 7.3) — best-effort eviction of recordings older
   * than `retentionDays`. Per-row S3 failures are logged + swallowed;
   * the row delete remains the authoritative state. Returns the count
   * of evicted rows.
   */
  async evictExpired(orgId: string, retentionDays: number): Promise<number> {
    if (retentionDays <= 0) {
      this.logger.warn(
        'evictExpired skipped — retentionDays must be > 0 (got ' + retentionDays + ')',
      );
      return 0;
    }
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
    const expired = await this.repo.find({
      where: { organizationId: orgId, startedAt: LessThan(cutoff) },
    });
    let evicted = 0;
    for (const row of expired) {
      if (row.storageKey) {
        try {
          await this.storage.deleteObject(row.storageKey);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            'evictExpired: s3 delete failed for ' + row.storageKey + ' (' + msg + ')',
          );
        }
      }
      await this.repo.delete({ id: row.id, organizationId: orgId });
      evicted += 1;
    }
    if (evicted > 0) {
      this.logger.log(
        'evictExpired evicted ' + evicted + ' recordings in org ' + orgId +
          ' older than ' + retentionDays + ' days',
      );
    }
    return evicted;
  }

  /**
   * Session 8.1 Track B — multipart upload init.
   *
   * Inserts a fresh `pending_upload` row, asks S3 to start a multipart
   * upload at the row's storage key, and signs one PUT URL per part.
   *
   * The caller-supplied `totalBytes` and `partSize` drive the part
   * count: `ceil(totalBytes / partSize)`. We refuse to sign more than
   * 10,000 part URLs (S3's hard cap) and we refuse part sizes below
   * 5 MiB (S3's minimum for a non-final part).
   *
   * On any failure after the row is INSERTed, we roll the row back AND
   * abort the S3 upload (best-effort) so the caller does not leak a
   * quota slot or a stuck multipart upload.
   */
  async initMultipartUpload(
    orgId: string,
    designerUserId: string,
    dto: InitMultipartRecordingDto,
  ): Promise<InitMultipartRecordingResponse> {
    const partSize = dto.partSize ?? MULTIPART_DEFAULT_PART_SIZE;
    if (partSize < MULTIPART_MIN_PART_SIZE) {
      throw new BadRequestException(
        'partSize ' + String(partSize) +
          ' is below the S3 minimum of ' + String(MULTIPART_MIN_PART_SIZE) + ' bytes',
      );
    }
    if (dto.totalBytes <= 0) {
      throw new BadRequestException('totalBytes must be > 0');
    }
    const partCount = Math.ceil(dto.totalBytes / partSize);
    if (partCount > MULTIPART_MAX_PARTS) {
      throw new BadRequestException(
        'Computed part count ' + String(partCount) +
          ' exceeds S3 cap of ' + String(MULTIPART_MAX_PARTS) +
          '; increase partSize',
      );
    }

    const id = randomUUID();
    const storageKey = 'recordings/' + orgId + '/' + id + '.webm';

    // Default `name` derived from `sessionId` when supplied so the
    // library page has a meaningful row even before the recorder finishes.
    const fallbackName =
      dto.sessionId !== undefined && dto.sessionId.length > 0
        ? 'Live preview ' + dto.sessionId
        : 'Live preview ' + new Date().toISOString();

    // Note on `targetScreenIds`: the multipart flow does NOT carry the
    // full target list (the upload is started after recording stops, by
    // which time the live-preview client may have torn down its targets).
    // We persist `screenId` (singular) into a 1-element array so the row
    // is still attributable to a screen; an empty array is fine when the
    // designer recorded a stand-alone preview.
    const entity = this.repo.create({
      id,
      organizationId: orgId,
      designerUserId,
      name: fallbackName,
      targetScreenIds:
        dto.screenId !== undefined && dto.screenId.length > 0
          ? [dto.screenId]
          : [],
      startedAt: new Date(),
      endedAt: null,
      durationMs: null,
      sizeBytes: dto.totalBytes,
      mimeType: dto.mimeType,
      storageKey,
      status: 'pending_upload',
    });

    try {
      await this.repo.save(entity);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'initMultipartUpload: failed to persist row for ' + id +
          ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to start chunked upload',
      );
    }

    let uploadId: string;
    try {
      uploadId = await this.storage.createMultipartUpload(
        storageKey,
        dto.mimeType,
      );
    } catch (error: unknown) {
      // Roll the row back so we don't leak a quota slot on a failed init.
      await this.repo
        .delete({ id, organizationId: orgId })
        .catch((cleanupErr: unknown) => {
          const err =
            cleanupErr instanceof Error
              ? cleanupErr
              : new Error(String(cleanupErr));
          this.logger.warn(
            'initMultipartUpload: row rollback failed for ' + id +
              ': ' + err.message,
          );
        });
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'initMultipartUpload: S3 createMultipartUpload failed for ' +
          storageKey + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to start chunked upload',
      );
    }

    let partUrls: string[];
    try {
      partUrls = await Promise.all(
        Array.from({ length: partCount }, (_, idx) =>
          this.storage.getPresignedPartUrl(
            storageKey,
            uploadId,
            idx + 1,
            MULTIPART_PART_URL_TTL_SEC,
          ),
        ),
      );
    } catch (error: unknown) {
      // Best-effort cleanup of both the S3 upload and the row.
      await this.storage
        .abortMultipartUpload(storageKey, uploadId)
        .catch((abortErr: unknown) => {
          const err =
            abortErr instanceof Error ? abortErr : new Error(String(abortErr));
          this.logger.warn(
            'initMultipartUpload: S3 abort during rollback failed for ' +
              storageKey + ': ' + err.message,
          );
        });
      await this.repo
        .delete({ id, organizationId: orgId })
        .catch((cleanupErr: unknown) => {
          const err =
            cleanupErr instanceof Error
              ? cleanupErr
              : new Error(String(cleanupErr));
          this.logger.warn(
            'initMultipartUpload: row rollback failed for ' + id +
              ': ' + err.message,
          );
        });
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'initMultipartUpload: failed to sign part URLs for ' + storageKey +
          ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to start chunked upload',
      );
    }

    this.logger.log(
      'initMultipartUpload recording ' + id + ' for org ' + orgId +
        ' (' + String(partCount) + ' parts, ' + String(partSize) +
        ' bytes/part, total=' + String(dto.totalBytes) + ')',
    );

    return {
      recordingId: id,
      uploadId,
      partUrls,
      partSize,
    };
  }

  /**
   * Session 8.1 Track B — multipart upload completion.
   *
   * Submits the ordered `(partNumber, etag)` list to S3, transitions
   * the row from `'pending_upload'` to `'processing'`, and enqueues
   * the post-finalize thumbnail extractor. (HLS enqueue is owned by
   * Track A — its PR will append a second `add()` call here once the
   * `PREVIEW_RECORDING_HLS_QUEUE` symbol exists; the upload state
   * machine in this method is Track B's only deliverable.)
   *
   * Idempotency: re-completing a row that's already past `pending_upload`
   * throws `ConflictException` rather than re-emitting jobs. The row's
   * authoritative `sizeBytes` is read back from S3 via `headObject` so
   * a client that lied about `totalBytes` at init time is corrected
   * before quota accounting is stamped.
   */
  async completeMultipartUpload(
    orgId: string,
    id: string,
    uploadId: string,
    parts: MultipartRecordingPart[],
  ): Promise<PreviewRecordingDto> {
    const row = await this.findEntity(orgId, id);
    if (row.status !== 'pending_upload') {
      throw new ConflictException(
        'Recording ' + id + ' is not in pending_upload (status=' + row.status + ')',
      );
    }
    if (!row.storageKey) {
      throw new ConflictException(
        'Recording ' + id + ' has no storage_key — cannot complete',
      );
    }
    if (parts.length === 0) {
      throw new BadRequestException('parts must not be empty');
    }

    try {
      await this.storage.completeMultipartUpload(
        row.storageKey,
        uploadId,
        parts,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'completeMultipartUpload: S3 complete failed for ' + row.storageKey +
          ' (uploadId=' + uploadId + '): ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to finalise chunked upload',
      );
    }

    // Read back the assembled object so the row carries the
    // authoritative size. A mismatch versus the client-declared
    // `totalBytes` is logged but does not fail the request — S3's
    // composite size IS the truth.
    const head = await this.storage.headObject(row.storageKey);
    if (head !== null && head.contentLength > 0) {
      row.sizeBytes = head.contentLength;
    }

    row.endedAt = new Date();
    row.status = 'processing';
    let saved: PreviewRecording;
    try {
      saved = await this.repo.save(row);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'completeMultipartUpload: row save failed for ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to finalise chunked upload',
      );
    }

    this.logger.log(
      'completeMultipartUpload recording ' + id + ' (' + String(parts.length) +
        ' parts, ' + String(saved.sizeBytes ?? 0) + ' bytes); status -> processing',
    );

    // Enqueue the thumbnail + HLS jobs. Both are best-effort and never
    // fail the multipart-complete lifecycle.
    if (saved.storageKey) {
      await this.enqueueThumbnailJob(orgId, id, saved.storageKey);
      await this.enqueueHlsJob(orgId, id, saved.storageKey);
    }

    const retention = await this.resolveRetentionContext(orgId);
    return toDto(saved, retention);
  }

  /**
   * Session 8.1 Track B — multipart upload abort.
   *
   * Releases every part S3 has buffered so far AND deletes the row.
   * Both calls are best-effort; an `AbortMultipartUpload` against a
   * stale `uploadId` is treated as a no-op by the S3 client wrapper,
   * so re-aborting after a network blip is safe.
   */
  async abortMultipartUpload(
    orgId: string,
    id: string,
    uploadId: string,
  ): Promise<void> {
    const row = await this.findEntity(orgId, id);
    if (row.status !== 'pending_upload') {
      throw new ConflictException(
        'Recording ' + id + ' is not in pending_upload (status=' + row.status + ')',
      );
    }
    if (row.storageKey) {
      try {
        await this.storage.abortMultipartUpload(row.storageKey, uploadId);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'abortMultipartUpload: S3 abort failed for ' + row.storageKey +
            ' (uploadId=' + uploadId + '), continuing with row delete: ' + err.message,
        );
      }
    }
    await this.repo.delete({ id, organizationId: orgId });
    this.logger.log(
      'abortMultipartUpload recording ' + id + ' for org ' + orgId +
        ' (uploadId=' + uploadId + '); row deleted',
    );
  }

  private async findEntity(orgId: string, id: string): Promise<PreviewRecording> {
    const row = await this.repo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!row) {
      throw new NotFoundException('Recording ' + id + ' not found');
    }
    return row;
  }
}

/**
 * Optional retention context for {@link toDto}. When both fields are
 * present the DTO carries a concrete `expiresAt` / `retentionDays`;
 * otherwise both fall back to `null` (the org plan could not be
 * resolved, or the unit-test hand-construct path is in effect).
 */
interface RetentionContext {
  policy: RecordingRetentionPolicy;
  plan: OrgPlan;
}

function toDto(
  row: PreviewRecording,
  retention?: RetentionContext,
): PreviewRecordingDto {
  const retentionDays = retention
    ? retention.policy.getRetentionDaysForPlan(retention.plan)
    : null;
  const expiresAt = retention
    ? retention.policy.computeExpiresAt(row.createdAt, retention.plan)
    : null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    designerUserId: row.designerUserId,
    name: row.name,
    targetScreenIds: [...row.targetScreenIds],
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    durationMs: row.durationMs,
    sizeBytes: row.sizeBytes,
    mimeType: row.mimeType,
    storageKey: row.storageKey,
    source: row.source,
    screenId: row.screenId ?? null,
    thumbnailStorageKey: row.thumbnailStorageKey ?? null,
    hlsManifestKey: row.hlsManifestKey ?? null,
    transcodeStatus: row.transcodeStatus ?? null,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    retentionDays,
    expiresAt,
  };
}
