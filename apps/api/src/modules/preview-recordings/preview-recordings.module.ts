import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LimitsModule } from '../../common/limits/limits.module';
import { AuthModule } from '../auth/auth.module';
import { Organization } from '../organizations/entities/organization.entity';
import { OrganizationsModule } from '../organizations/organizations.module';
import { WorkersModule } from '../../workers/workers.module';
import { PREVIEW_RECORDING_THUMBNAIL_QUEUE } from '../../workers/preview-recording-thumbnail.constants';
import { PREVIEW_RECORDING_HLS_QUEUE } from '../../workers/preview-recording-hls.constants';
import { PreviewRecording } from './entities/preview-recording.entity';
import { RecordingShareToken } from './entities/recording-share-token.entity';
import { PreviewRecordingsController } from './preview-recordings.controller';
import {
  ShareResolverController,
  ShareTokensCrudController,
} from './recording-share-tokens.controller';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { PreviewRecordingsRetentionService } from './preview-recordings-retention.service';
import { PreviewRecordingsService } from './preview-recordings.service';
import { RecordingRetentionPolicy } from './recording-retention-policy';
import { RecordingShareTokensService } from './recording-share-tokens.service';

/**
 * Session 7.3 — server-side recording library. Owns the
 * `live_preview_recordings` row + the presigned upload / playback flow.
 *
 * Session 7.4 Track C — adds `PreviewRecordingsRetentionService`, a
 * 24h sweeper that walks every org and applies the per-plan retention
 * window (configured via `PREVIEW_RECORDING_RETENTION_*_DAYS` env vars).
 *
 * Session 8.0 Track B — adds `RecordingShareTokensService` plus two
 * controllers: `ShareTokensCrudController` (JWT-gated mint/list/revoke
 * for OWNER/ADMIN/EDITOR) and `ShareResolverController` (PUBLIC token
 * resolver under `/preview-recordings/share/:token`).
 *
 * Imports:
 *   - `TypeOrmModule.forFeature([PreviewRecording, Organization])` —
 *     the retention sweeper reads `Organization.plan` to pick a window.
 *   - `WorkersModule` for the `MEDIA_STORAGE` provider (S3 client).
 *   - `LimitsModule` so `LimitsGuard` is available for the
 *     `@CheckLimit('previewRecordings')` decorator on the create endpoint.
 *   - `AuthModule` (forward-ref) for `JwtAuthGuard`.
 *   - `OrganizationsModule` (forward-ref) for `TenantGuard`.
 */
@Module({
  imports: [
    // Cross-replica sweep leader lock for the retention sweep (perf 3.2).
    SweepsModule,
    TypeOrmModule.forFeature([
      PreviewRecording,
      RecordingShareToken,
      Organization,
    ]),
    // Session 8.0 Track A — register the thumbnail-extract queue here so
    // `PreviewRecordingsService` can `@InjectQueue` it. The processor +
    // queue defaults are owned by `WorkersModule`; this module only needs
    // a producer-side handle.
    BullModule.registerQueue({ name: PREVIEW_RECORDING_THUMBNAIL_QUEUE }),
    // Session 8.1 Track A — register the HLS ladder queue here so
    // `PreviewRecordingsService` can `@InjectQueue` it. The processor
    // + queue defaults are owned by `WorkersModule`; this module only
    // needs a producer-side handle.
    BullModule.registerQueue({ name: PREVIEW_RECORDING_HLS_QUEUE }),
    LimitsModule,
    forwardRef(() => AuthModule),
    forwardRef(() => OrganizationsModule),
    // Screen-capture (SA-16 / ST-11) — WorkersModule now reaches BACK into this
    // module (its gated `ScreenRecordingProcessor` reuses
    // `PreviewRecordingsService.finalize`), so the previously-plain import must
    // be a forwardRef to break the resulting cycle.
    forwardRef(() => WorkersModule),
  ],
  controllers: [
    PreviewRecordingsController,
    ShareTokensCrudController,
    ShareResolverController,
  ],
  providers: [
    RecordingRetentionPolicy,
    PreviewRecordingsService,
    PreviewRecordingsRetentionService,
    RecordingShareTokensService,
  ],
  exports: [
    PreviewRecordingsService,
    PreviewRecordingsRetentionService,
    RecordingRetentionPolicy,
    RecordingShareTokensService,
    TypeOrmModule,
  ],
})
export class PreviewRecordingsModule {}
