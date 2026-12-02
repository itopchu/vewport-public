import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../config/app.config';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { Composition } from '../modules/compositions/entities/composition.entity';
import { Design } from '../modules/designs/entities/design.entity';
import { MediaAsset } from '../modules/media/entities/media-asset.entity';
import { MediaContent } from '../modules/media/entities/media-content.entity';
import { MediaTokenService } from '../modules/media/services/media-token.service';
import { Playlist } from '../modules/playlists/entities/playlist.entity';
import { PlaylistItem } from '../modules/playlists/entities/playlist-item.entity';
import { PreviewRecording } from '../modules/preview-recordings/entities/preview-recording.entity';
import { VideoWall } from '../modules/video-walls/entities/video-wall.entity';
import { LocalThumbnailStorage } from './storage/local-thumbnail-storage';
import { MEDIA_STORAGE } from './storage/media-storage.token';
import type { MediaStorage } from './storage/media-storage.interface';
import { S3MediaStorage } from './storage/s3-media-storage';
import { THUMBNAIL_STORAGE } from './storage/thumbnail-storage.token';
import type { ThumbnailStorage } from './storage/thumbnail-storage.interface';
import { gatedQueueWorkerProvider } from './gated-queue-worker.provider';
import { MEDIA_QUEUE } from './media.constants';
import { MediaProcessor } from './media.processor';
import { THUMBNAIL_QUEUE } from './thumbnail.constants';
import { ThumbnailProcessor } from './thumbnail.processor';
import { PREVIEW_RECORDING_THUMBNAIL_QUEUE } from './preview-recording-thumbnail.constants';
import { PreviewRecordingThumbnailProcessor } from './preview-recording-thumbnail.processor';
import {
  PREVIEW_RECORDING_HLS_DEFAULT_JOB_OPTIONS,
  PREVIEW_RECORDING_HLS_QUEUE,
} from './preview-recording-hls.constants';
import { PreviewRecordingHlsProcessor } from './preview-recording-hls.processor';
import {
  SCREEN_RECORDING_DEFAULT_JOB_OPTIONS,
  SCREEN_RECORDING_QUEUE,
} from './screen-recording.constants';
import { ScreenRecordingProcessor } from './screen-recording.processor';
import {
  OFFICE_CONVERT_DEFAULT_JOB_OPTIONS,
  OFFICE_CONVERT_QUEUE,
} from './office-convert.constants';
import { OfficeConvertProcessor } from './office-convert.processor';
import { OfficeConversionService } from './office-convert.service';
import { PreviewRecordingsModule } from '../modules/preview-recordings/preview-recordings.module';
import { PreviewRecordingsService } from '../modules/preview-recordings/preview-recordings.service';

/**
 * Screen-capture (SA-16 / ST-11) — the headless-recorder CONSUMER is gated on
 * `RECORDER_WORKER_ENABLED`. The api image has no Chromium, so it leaves the
 * flag off and never attaches the worker; the dedicated `recorder` compose
 * service (docker/recorder.Dockerfile) sets it true and is the only process
 * that drains the `screen-recording` queue.
 *
 * The factory injects the processor's deps + builds it ONLY when enabled —
 * returning `null` otherwise, which Nest treats as a no-op provider so the
 * `@Processor` worker is never registered (mirrors the conditional OAuth
 * strategy providers in AuthModule).
 */
const screenRecordingProcessorProvider: Provider = {
  provide: ScreenRecordingProcessor,
  inject: [ConfigService, MEDIA_STORAGE, PreviewRecordingsService],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    storage: MediaStorage,
    recordings: PreviewRecordingsService,
  ): ScreenRecordingProcessor | null => {
    if (!config.get('RECORDER_WORKER_ENABLED', { infer: true })) {
      return null;
    }
    return new ScreenRecordingProcessor(config, storage, recordings);
  },
};

/**
 * Office/deck conversion (P1b) — same conditional posture as the screen
 * recorder. The processor is built ONLY when `OFFICE_CONVERT_WORKER_ENABLED`
 * is true (the dedicated `office-convert` service has LibreOffice + poppler);
 * the api leaves it off and never attaches the worker. The DB-assembly service
 * (`OfficeConversionService`) is always provided so it can be injected here.
 */
const officeConvertProcessorProvider: Provider = {
  provide: OfficeConvertProcessor,
  inject: [ConfigService, OfficeConversionService, MEDIA_STORAGE],
  useFactory: (
    config: ConfigService<EnvConfig, true>,
    conversion: OfficeConversionService,
    storage: MediaStorage,
  ): OfficeConvertProcessor | null => {
    if (!config.get('OFFICE_CONVERT_WORKER_ENABLED', { infer: true })) {
      return null;
    }
    return new OfficeConvertProcessor(config, conversion, storage);
  },
};

/**
 * Shared consumers (idle-load reduction, 2026-07-21) — the four processors
 * this module owns directly are role-gated on `QUEUE_WORKERS_ENABLED` via
 * {@link gatedQueueWorkerProvider}, so a secondary full-app container (the
 * recorder boots the SAME AppModule) doesn't attach a duplicate copy of every
 * shared worker. The job-specific flags above are unchanged.
 */
const thumbnailProcessorProvider: Provider = gatedQueueWorkerProvider({
  processor: ThumbnailProcessor,
  dependencies: [
    getRepositoryToken(Design),
    getRepositoryToken(Composition),
    getRepositoryToken(VideoWall),
    THUMBNAIL_STORAGE,
  ],
  create: (
    designRepo: Repository<Design>,
    compositionRepo: Repository<Composition>,
    videoWallRepo: Repository<VideoWall>,
    storage: ThumbnailStorage,
  ) => new ThumbnailProcessor(designRepo, compositionRepo, videoWallRepo, storage),
});

const mediaProcessorProvider: Provider = gatedQueueWorkerProvider({
  processor: MediaProcessor,
  dependencies: [
    getRepositoryToken(MediaAsset),
    getRepositoryToken(MediaContent),
    MEDIA_STORAGE,
    REDIS_CLIENT,
    MediaTokenService,
    ConfigService,
  ],
  create: (
    mediaRepo: Repository<MediaAsset>,
    mediaContentRepo: Repository<MediaContent>,
    storage: MediaStorage,
    redis: Redis,
    mediaToken: MediaTokenService,
    // Phase 4.3 — TRANSCODE_THREADS encode cap.
    config: ConfigService<EnvConfig, true>,
  ) =>
    new MediaProcessor(
      mediaRepo,
      mediaContentRepo,
      storage,
      redis,
      mediaToken,
      config,
    ),
});

const previewRecordingThumbnailProcessorProvider: Provider =
  gatedQueueWorkerProvider({
    processor: PreviewRecordingThumbnailProcessor,
    dependencies: [getRepositoryToken(PreviewRecording), MEDIA_STORAGE],
    create: (repo: Repository<PreviewRecording>, storage: MediaStorage) =>
      new PreviewRecordingThumbnailProcessor(repo, storage),
  });

const previewRecordingHlsProcessorProvider: Provider = gatedQueueWorkerProvider({
  processor: PreviewRecordingHlsProcessor,
  dependencies: [getRepositoryToken(PreviewRecording), MEDIA_STORAGE],
  create: (repo: Repository<PreviewRecording>, storage: MediaStorage) =>
    new PreviewRecordingHlsProcessor(repo, storage),
});

/**
 * Registers all background-job consumers and their supporting DI bindings.
 * The global Bull connection is configured once in AppModule via
 * `BullModule.forRootAsync`; this module only owns queue registration and
 * worker providers.
 */
@Module({
  imports: [
    BullModule.registerQueue({
      name: THUMBNAIL_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 86_400, count: 100 },
        removeOnFail: { age: 7 * 86_400, count: 500 },
      },
    }),
    BullModule.registerQueue({
      name: MEDIA_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 86_400, count: 100 },
        removeOnFail: { age: 7 * 86_400, count: 500 },
      },
    }),
    // Session 8.0 Track A — single-attempt queue: thumbnail extraction is
    // best-effort, so a failed job is not retried. A dead webm would
    // otherwise burn CPU on every retry.
    BullModule.registerQueue({
      name: PREVIEW_RECORDING_THUMBNAIL_QUEUE,
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: { age: 86_400, count: 100 },
        removeOnFail: { age: 7 * 86_400, count: 500 },
      },
    }),
    // Session 8.1 Track A — HLS ladder transcode queue. Two attempts
    // with a 60s exponential backoff: transcodes are expensive but a
    // transient S3/Redis blip is worth one retry. The processor stamps
    // `transcode_status='failed'` after the second exhaustion.
    BullModule.registerQueue({
      name: PREVIEW_RECORDING_HLS_QUEUE,
      defaultJobOptions: PREVIEW_RECORDING_HLS_DEFAULT_JOB_OPTIONS,
    }),
    // Screen-capture (SA-16 / ST-11) — register the headless screen-recorder
    // queue. This module OWNS the queue defaults; the consumer
    // (`ScreenRecordingProcessor`) is registered below, gated on
    // RECORDER_WORKER_ENABLED. The producer-side handle is registered in
    // ScreensModule so `ScreensService` can `@InjectQueue` it.
    BullModule.registerQueue({
      name: SCREEN_RECORDING_QUEUE,
      defaultJobOptions: SCREEN_RECORDING_DEFAULT_JOB_OPTIONS,
    }),
    // Office/deck conversion (P1b) — this module owns the queue defaults; the
    // consumer (OfficeConvertProcessor) is gated on OFFICE_CONVERT_WORKER_ENABLED
    // below. The producer handle is registered in MediaModule so MediaService
    // can @InjectQueue it.
    BullModule.registerQueue({
      name: OFFICE_CONVERT_QUEUE,
      defaultJobOptions: OFFICE_CONVERT_DEFAULT_JOB_OPTIONS,
    }),
    // The thumbnail processor now stamps `thumbnail_url` on three tables
    // (design / composition / video_wall), so all three entity repos are
    // registered here. Registering the entity repos in WorkersModule does
    // NOT pull in the owning modules' services — only the TypeORM
    // repositories — so no circular dependency is introduced.
    TypeOrmModule.forFeature([
      Design,
      Composition,
      VideoWall,
      MediaAsset,
      MediaContent,
      PreviewRecording,
      // P1b — the office-convert assembly creates per-page IMAGE media +
      // Compositions + a Playlist (+ items) directly via repos, so register
      // them here. Registering the repos does NOT pull in the owning modules'
      // services, so no circular dependency is introduced.
      Playlist,
      PlaylistItem,
    ]),
    // Screen-capture (SA-16 / ST-11) — the recorder processor reuses
    // `PreviewRecordingsService.finalize()` (and `markFailed`). That module
    // already imports WorkersModule for `MEDIA_STORAGE`, so the dependency is
    // mutual — `forwardRef` on BOTH sides breaks the cycle (mirrors the
    // ScreensModule ↔ PlayerApiModule pattern). The processor is only
    // instantiated when RECORDER_WORKER_ENABLED=true, so the api process
    // never actually pulls the service through this edge.
    forwardRef(() => PreviewRecordingsModule),
  ],
  providers: [
    thumbnailProcessorProvider,
    // Stabilization 3.3 — MediaProcessor authors token-mode HLS manifest
    // twins via MediaTokenService (a thin ConfigService-only helper; provided
    // locally like CompositionsModule does, to avoid importing MediaModule).
    MediaTokenService,
    mediaProcessorProvider,
    previewRecordingThumbnailProcessorProvider,
    previewRecordingHlsProcessorProvider,
    screenRecordingProcessorProvider,
    OfficeConversionService,
    officeConvertProcessorProvider,
    {
      provide: THUMBNAIL_STORAGE,
      useClass: LocalThumbnailStorage,
    },
    {
      provide: MEDIA_STORAGE,
      useClass: S3MediaStorage,
    },
  ],
  exports: [BullModule, MEDIA_STORAGE],
})
export class WorkersModule {}
