import { BullModule } from '@nestjs/bullmq';
import { Module, forwardRef, type Provider } from '@nestjs/common';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { MediaModule } from '../media/media.module';
import { PlayerApiModule } from '../player-api/player-api.module';
import { Screen } from '../screens/entities/screen.entity';
import { gatedQueueWorkerProvider } from '../../workers/gated-queue-worker.provider';
import { MEDIA_STORAGE } from '../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../workers/storage/media-storage.interface';
import { WorkersModule } from '../../workers/workers.module';
import { ScreenSnapshotsController } from './screen-snapshots.controller';
import { ScreenSnapshotsService } from './screen-snapshots.service';
import {
  LIVESTREAM_SNAPSHOT_JOB_OPTIONS,
  LIVESTREAM_SNAPSHOT_QUEUE,
} from './workers/livestream-snapshot.constants';
import { LivestreamSnapshotProcessor } from './workers/livestream-snapshot.processor';
import { SweepsModule } from '../../common/sweeps/sweeps.module';
import { LivestreamSnapshotScheduler } from './workers/livestream-snapshot.scheduler';
import { LivestreamSnapshotSignalService } from './workers/livestream-snapshot-signal.service';

/**
 * Role-gated consumer (QUEUE_WORKERS_ENABLED) — the ffmpeg frame-grab worker
 * only attaches in processes that run the shared queue workers. The producer
 * (LivestreamSnapshotScheduler) is gated separately on
 * BACKGROUND_SCHEDULERS_ENABLED inside its own onModuleInit.
 */
const livestreamSnapshotProcessorProvider: Provider = gatedQueueWorkerProvider({
  processor: LivestreamSnapshotProcessor,
  dependencies: [
    getRepositoryToken(Screen),
    MEDIA_STORAGE,
    ScreenSnapshotsService,
  ],
  create: (
    screenRepo: Repository<Screen>,
    storage: MediaStorage,
    snapshots: ScreenSnapshotsService,
  ) => new LivestreamSnapshotProcessor(screenRepo, storage, snapshots),
});

// Phase A — player-facing snapshot ingestion + dashboard hydration.
// Phase C — server-side ffmpeg worker for livestream screens.
// Wired separately from ScreensModule so the player-auth surface stays
// isolated from the user-JWT surface and so each phase of the snapshot
// rollout can be added without re-cracking screens.module.
@Module({
  imports: [
    TypeOrmModule.forFeature([Screen]),
    MediaModule, // brings MediaUrlSigner
    WorkersModule, // brings MEDIA_STORAGE binding for direct PUT/HEAD
    forwardRef(() => PlayerApiModule), // brings ScreenTokenGuard via export
    BullModule.registerQueue({
      name: LIVESTREAM_SNAPSHOT_QUEUE,
      defaultJobOptions: LIVESTREAM_SNAPSHOT_JOB_OPTIONS,
    }),
    // Cross-replica sweep leader lock for the snapshot scheduler (perf 3.2).
    SweepsModule,
  ],
  controllers: [ScreenSnapshotsController],
  providers: [
    ScreenSnapshotsService,
    livestreamSnapshotProcessorProvider,
    // Emergency-override activity signal: Screen entity-subscriber (write
    // side) + the scheduler's skip-gate (read side). Registered in every
    // process so any container that mutates Screen rows produces the signal.
    LivestreamSnapshotSignalService,
    LivestreamSnapshotScheduler,
  ],
  exports: [ScreenSnapshotsService], // ScreensService consumes hydrate()
})
export class ScreenSnapshotsModule {}
