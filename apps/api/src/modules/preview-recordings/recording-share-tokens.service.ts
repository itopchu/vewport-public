import {
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import type {
  CreateShareTokenResponse,
  PublicSharedRecording,
  RecordingShareToken as RecordingShareTokenDto,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { PreviewRecording } from './entities/preview-recording.entity';
import { RecordingShareToken } from './entities/recording-share-token.entity';
import { PreviewRecordingsService } from './preview-recordings.service';

/** 7 days — the default token lifetime when the client omits ttlSeconds. */
const DEFAULT_TTL_SECONDS = 7 * 86_400;
/** Hard cap on token lifetime — even if the client requests longer. */
const MAX_TTL_SECONDS = 90 * 86_400;
/**
 * 32 random bytes → 43 base64url chars. Picked to match the spec's
 * `crypto.randomBytes(32).toString('base64url')` instruction. NEVER
 * reuse a value here; collision probability with 256 bits of entropy is
 * effectively zero, so we don't bother retrying on the unique-violation
 * path — let the DB raise.
 */
const TOKEN_ENTROPY_BYTES = 32;

/**
 * Session 8.0 Track B — public share-token service.
 *
 * Three callers hit this service:
 *  1. The JWT-gated CRUD controller: `create()`, `list()`, `revoke()` —
 *     all tenant-scoped, restricted to OWNER/ADMIN/EDITOR via the
 *     controller's `@Roles(...)` decorator.
 *  2. The public resolver controller: `resolve(token)` — NOT tenant-scoped
 *     because the token IS the auth. Returns 404 for every invalid case
 *     (missing, revoked, expired, recording-not-ready) so the API never
 *     leaks token existence.
 *
 * `resolve()` re-uses `PreviewRecordingsService.getPlaybackUrl(orgId, id)`
 * via DI to issue the short-TTL presigned URL — the playback path stays
 * a single source of truth for "is this recording playable?".
 */
@Injectable()
export class RecordingShareTokensService {
  private readonly logger = new Logger(RecordingShareTokensService.name);

  constructor(
    @InjectRepository(RecordingShareToken)
    private readonly repo: Repository<RecordingShareToken>,
    @InjectRepository(PreviewRecording)
    private readonly recordings: Repository<PreviewRecording>,
    private readonly recordingsService: PreviewRecordingsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Mint a token for `recordingId` in `orgId`. Caps `ttlSeconds` at 90
   * days; defaults to 7 days when undefined. Returns the persisted row's
   * id, the raw token, the public `<APP_URL>/share/<token>` URL, and the
   * computed expiry as ISO 8601.
   */
  async create(
    orgId: string,
    recordingId: string,
    userId: string,
    ttlSeconds: number = DEFAULT_TTL_SECONDS,
  ): Promise<CreateShareTokenResponse> {
    const recording = await this.recordings.findOne({
      where: { id: recordingId, organizationId: orgId },
    });
    if (!recording) {
      throw new NotFoundException(
        'Recording ' + recordingId + ' not found',
      );
    }

    const requestedTtl =
      ttlSeconds > 0 ? ttlSeconds : DEFAULT_TTL_SECONDS;
    const cappedTtl = Math.min(requestedTtl, MAX_TTL_SECONDS);
    if (cappedTtl !== requestedTtl) {
      this.logger.warn(
        'create share-token: ttlSeconds ' +
          requestedTtl +
          ' clamped to ' +
          cappedTtl +
          ' for recording ' +
          recordingId,
      );
    }

    const token = randomBytes(TOKEN_ENTROPY_BYTES).toString('base64url');
    const expiresAt = new Date(Date.now() + cappedTtl * 1000);

    const entity = this.repo.create({
      recordingId,
      token,
      expiresAt,
      createdByUserId: userId,
      viewCount: 0,
      lastViewedAt: null,
      revokedAt: null,
    });
    const saved = await this.repo.save(entity);

    const appUrl = this.config
      .get('APP_URL', { infer: true })
      .replace(/\/$/, '');
    const url = appUrl + '/share/' + token;

    this.logger.log(
      'created share-token ' +
        saved.id +
        ' for recording ' +
        recordingId +
        ' (expires ' +
        expiresAt.toISOString() +
        ')',
    );

    return {
      id: saved.id,
      token,
      url,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * List active (non-revoked) tokens for `recordingId` in `orgId`.
   * Tenant-scoped: confirms the recording belongs to the org first so a
   * cross-org `id` can't enumerate someone else's tokens.
   */
  async list(
    orgId: string,
    recordingId: string,
  ): Promise<RecordingShareTokenDto[]> {
    const recording = await this.recordings.findOne({
      where: { id: recordingId, organizationId: orgId },
    });
    if (!recording) {
      throw new NotFoundException(
        'Recording ' + recordingId + ' not found',
      );
    }
    const rows = await this.repo.find({
      where: { recordingId, revokedAt: IsNull() },
      order: { createdAt: 'DESC' },
    });
    return rows.map(toDto);
  }

  /**
   * Revoke `tokenId` in `orgId`. Idempotent — re-revoking a row already
   * marked revoked is a no-op (no error, no second timestamp). Verifies
   * the token belongs to a recording in `orgId` before mutating.
   */
  async revoke(orgId: string, tokenId: string): Promise<void> {
    const row = await this.repo.findOne({ where: { id: tokenId } });
    if (!row) {
      throw new NotFoundException('Share token ' + tokenId + ' not found');
    }
    const recording = await this.recordings.findOne({
      where: { id: row.recordingId, organizationId: orgId },
    });
    if (!recording) {
      // Don't reveal whether the token exists for a different org.
      throw new NotFoundException('Share token ' + tokenId + ' not found');
    }
    if (row.revokedAt) {
      this.logger.log(
        'revoke share-token ' + tokenId + ' — already revoked, no-op',
      );
      return;
    }
    row.revokedAt = new Date();
    await this.repo.save(row);
    this.logger.log('revoked share-token ' + tokenId);
  }

  /**
   * Public resolver — NOT tenant-scoped because the token IS the auth.
   *
   * Throws `NotFoundException` (404) for every invalid case so the API
   * never leaks whether a given token existed:
   *   - row not found
   *   - `revokedAt` is set
   *   - `expiresAt` is in the past
   *   - associated recording's status is not 'ready'
   *
   * On success, increments `viewCount` + stamps `lastViewedAt`, then
   * issues a short-TTL presigned playback URL via the recordings service.
   */
  async resolve(token: string): Promise<PublicSharedRecording> {
    if (!token || token.length === 0) {
      throw new NotFoundException('Share link is invalid or expired');
    }
    const row = await this.repo.findOne({ where: { token } });
    if (!row) {
      throw new NotFoundException('Share link is invalid or expired');
    }
    if (row.revokedAt !== null) {
      throw new NotFoundException('Share link is invalid or expired');
    }
    if (row.expiresAt.getTime() < Date.now()) {
      throw new NotFoundException('Share link is invalid or expired');
    }

    const recording = await this.recordings.findOne({
      where: { id: row.recordingId },
    });
    if (!recording) {
      throw new NotFoundException('Share link is invalid or expired');
    }
    if (recording.status !== 'ready') {
      throw new NotFoundException('Share link is invalid or expired');
    }

    // Bump view count + last-viewed timestamp. We use repo.update
    // (single UPDATE, no second SELECT) so a flood of public traffic
    // doesn't dirty the row's other columns by re-saving the entity.
    await this.repo.update(
      { id: row.id },
      {
        viewCount: row.viewCount + 1,
        lastViewedAt: new Date(),
      },
    );

    const playback = await this.recordingsService.getPlaybackUrl(
      recording.organizationId,
      recording.id,
    );

    return {
      recording: {
        id: recording.id,
        name: recording.name,
        durationMs: recording.durationMs,
        sizeBytes: recording.sizeBytes,
        mimeType: recording.mimeType,
      },
      playbackUrl: {
        url: playback.url,
        expiresAt: playback.expiresAt,
      },
    };
  }
}

function toDto(row: RecordingShareToken): RecordingShareTokenDto {
  return {
    id: row.id,
    recordingId: row.recordingId,
    token: row.token,
    expiresAt: row.expiresAt.toISOString(),
    createdByUserId: row.createdByUserId,
    viewCount: row.viewCount,
    lastViewedAt: row.lastViewedAt ? row.lastViewedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}
