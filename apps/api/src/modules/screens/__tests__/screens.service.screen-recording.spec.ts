import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { Queue } from 'bullmq';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import {
  SCREEN_RECORDING_JOB_NAME,
  type ScreenRecordingJobData,
} from '../../../workers/screen-recording.constants';

/**
 * Screen-capture (SA-16 / ST-11) — unit coverage for
 * {@link ScreensService.startScreenRecording}:
 *  1. happy path enqueues exactly one job on SCREEN_RECORDING_QUEUE with the
 *     committed ScreenRecordingJobData shape (recorder token + kiosk URL +
 *     screen resolution), and the recording row is reserved with the
 *     `screen_capture` source;
 *  2. an org already over its storage quota is refused (403) BEFORE any
 *     recording row is reserved or job enqueued.
 */
describe('ScreensService.startScreenRecording', () => {
  const ORG = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  const USER = 'user-1';
  const RECORDER_TOKEN = 'recv1.payload.sig';

  function buildScreen(): Screen {
    const s = new Screen();
    s.id = SCREEN_ID;
    s.organizationId = ORG;
    s.name = 'Lobby';
    s.slug = 'lobby-1-GGMP';
    s.orientation = ScreenOrientation.LANDSCAPE;
    s.resolutionW = 3840;
    s.resolutionH = 2160;
    s.status = ScreenStatus.ONLINE;
    s.tokenHash = 'hash';
    return s;
  }

  /**
   * findOne() builds a query builder and reads getRawAndEntities. We return
   * the screen for that single call.
   */
  function makeScreenRepo(screen: Screen | null): Repository<Screen> {
    const qb: Record<string, unknown> = {};
    for (const m of ['leftJoin', 'addSelect', 'where', 'andWhere']) {
      qb[m] = jest.fn(() => qb);
    }
    qb.getRawAndEntities = jest.fn(async () => ({
      entities: screen ? [screen] : [],
      raw: [],
    }));
    return {
      createQueryBuilder: jest.fn(() => qb),
    } as unknown as Repository<Screen>;
  }

  function makeService(opts: {
    screen: Screen | null;
    usedBytes: number;
    maxStorageMb: number;
    queueAdd: jest.Mock;
    createPending: jest.Mock;
    findById: jest.Mock;
  }): ScreensService {
    const screenRepo = makeScreenRepo(opts.screen);
    const organizations = {
      findById: jest.fn(async () => ({
        id: ORG,
        plan: 'professional',
        screenAddonQuantity: 0,
        seatAddonQuantity: 0,
        maxStorage: opts.maxStorageMb,
      })),
    } as never;
    const recorderTokens = {
      mint: jest.fn(() => RECORDER_TOKEN),
    } as never;
    const previewRecordings = {
      createScreenCapturePending: opts.createPending,
      findById: opts.findById,
    } as never;
    const storageUsage = {
      usedBytes: jest.fn(async () => opts.usedBytes),
    } as never;
    const queue = { add: opts.queueAdd } as unknown as Queue<ScreenRecordingJobData>;
    const config = {
      get: jest.fn(() => 'https://play.vewport.com'),
    } as never;

    return new ScreensService(
      screenRepo,
      {} as never, // videoWallRepo
      organizations,
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      recorderTokens,
      previewRecordings,
      storageUsage,
      queue as never,
      config,
      {} as never, // alertRepo (P2)
    );
  }

  it('enqueues one capture job with the committed job shape on the happy path', async () => {
    const queueAdd = jest.fn(async () => undefined);
    const createPending = jest.fn(async () => ({
      id: 'rec-1',
      presignedUploadUrl: 'https://s3/put',
      storageKey: 'recordings/org-1/rec-1.webm',
    }));
    const findById = jest.fn(async () => ({ id: 'rec-1', source: 'screen_capture' }));
    const svc = makeService({
      screen: buildScreen(),
      usedBytes: 10,
      maxStorageMb: 50_000,
      queueAdd,
      createPending,
      findById,
    });

    const result = await svc.startScreenRecording(ORG, SCREEN_ID, 30, USER);

    // Row reserved with the screen_capture origin.
    expect(createPending).toHaveBeenCalledTimes(1);
    const createPendingArgs = createPending.mock.calls[0] as unknown[];
    expect(createPendingArgs[3]).toBe(SCREEN_ID);

    // Exactly one job, named `capture`, with the full committed shape.
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const queueArgs = queueAdd.mock.calls[0] as unknown[];
    expect(queueArgs[0]).toBe(SCREEN_RECORDING_JOB_NAME);
    const job = queueArgs[1] as ScreenRecordingJobData;
    expect(job).toMatchObject({
      recordingId: 'rec-1',
      orgId: ORG,
      screenId: SCREEN_ID,
      durationMs: 30_000,
      recorderToken: RECORDER_TOKEN,
      width: 3840,
      height: 2160,
    });
    expect(job.playerUrl).toContain('https://play.vewport.com/lobby-1-GGMP');
    expect(job.playerUrl).toContain('recorderToken=' + RECORDER_TOKEN);

    // Returns the pending row DTO (no presigned upload URL leaked).
    expect(result).toEqual({ id: 'rec-1', source: 'screen_capture' });
    expect(findById).toHaveBeenCalledWith(ORG, 'rec-1');
  });

  it('refuses (403) and enqueues nothing when the org is over its storage quota', async () => {
    const queueAdd = jest.fn(async () => undefined);
    const createPending = jest.fn();
    const findById = jest.fn();
    const svc = makeService({
      screen: buildScreen(),
      // 50 GB cap in MB → 50_000 * 1024 * 1024 bytes; used exceeds it.
      usedBytes: 50_000 * 1024 * 1024 + 1,
      maxStorageMb: 50_000,
      queueAdd,
      createPending,
      findById,
    });

    await expect(
      svc.startScreenRecording(ORG, SCREEN_ID, 30, USER),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(createPending).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });
});
