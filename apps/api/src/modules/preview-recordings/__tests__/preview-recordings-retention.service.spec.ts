import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { EnvConfig } from '../../../config/app.config';
import type { Organization } from '../../organizations/entities/organization.entity';
import { PreviewRecordingsRetentionService } from '../preview-recordings-retention.service';
import type { PreviewRecordingsService } from '../preview-recordings.service';
import { RecordingRetentionPolicy } from '../recording-retention-policy';

/**
 * Unit tests for {@link PreviewRecordingsRetentionService} — the
 * Session 7.4 Track C 24h sweeper that walks every org and applies
 * `PreviewRecordingsService.evictExpired(orgId, days)` with the
 * per-plan retention window.
 */

type RetentionEnvSubset = Pick<
  EnvConfig,
  | 'PREVIEW_RECORDING_RETENTION_FREE_DAYS'
  | 'PREVIEW_RECORDING_RETENTION_PRO_DAYS'
  | 'PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS'
  | 'PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS'
>;

const DEFAULT_RETENTION: RetentionEnvSubset = {
  PREVIEW_RECORDING_RETENTION_FREE_DAYS: 7,
  PREVIEW_RECORDING_RETENTION_PRO_DAYS: 30,
  PREVIEW_RECORDING_RETENTION_BUSINESS_DAYS: 365,
  PREVIEW_RECORDING_RETENTION_ENTERPRISE_DAYS: 365,
};

function makeConfig(
  values: RetentionEnvSubset = DEFAULT_RETENTION,
): ConfigService<EnvConfig, true> {
  return {
    get: <K extends keyof EnvConfig>(key: K): EnvConfig[K] | undefined =>
      values[key as keyof RetentionEnvSubset] as EnvConfig[K] | undefined,
  } as unknown as ConfigService<EnvConfig, true>;
}

/**
 * Build a real {@link RecordingRetentionPolicy} from the test config.
 * The sweeper now delegates the per-plan window lookup to this policy
 * (shared with `PreviewRecordingsService` so the eviction window and
 * the `expiresAt` the api surfaces can never drift apart).
 */
function makePolicy(
  values: RetentionEnvSubset = DEFAULT_RETENTION,
): RecordingRetentionPolicy {
  return new RecordingRetentionPolicy(makeConfig(values));
}

interface OrgFixture {
  id: string;
  plan: OrgPlan;
}

function makeOrgRepo(orgs: OrgFixture[]): Repository<Organization> {
  const repo = {
    find: jest.fn(async (): Promise<Organization[]> => {
      // The service only reads `id` and `plan`; an unsafe-cast keeps
      // the fixture shape tiny without forcing us to fill every
      // Organization column.
      return orgs as unknown as Organization[];
    }),
  };
  return repo as unknown as Repository<Organization>;
}

interface RecordingsStub {
  service: PreviewRecordingsService;
  evictExpired: jest.Mock<Promise<number>, [string, number]>;
}

function makeRecordings(
  impl: (orgId: string, days: number) => Promise<number> = async () => 0,
): RecordingsStub {
  const evictExpired = jest.fn(impl);
  const service = { evictExpired } as unknown as PreviewRecordingsService;
  return { service, evictExpired };
}

/** Sweep-coordinator stub: always leader (specs drive `sweep()` directly). */
function makeSweeps(): SweepCoordinatorService {
  return {
    tryAcquire: jest.fn(async () => true),
    withLeaderLock: jest.fn(
      async (_name: string, _intervalMs: number, run: () => Promise<unknown>) => {
        await run();
      },
    ),
  } as unknown as SweepCoordinatorService;
}

describe('PreviewRecordingsRetentionService', () => {
  it('walks every org with the per-plan retention window', async () => {
    const { service: recordings, evictExpired } = makeRecordings(
      async () => 2,
    );
    const orgs: OrgFixture[] = [
      { id: 'org-free', plan: OrgPlan.FREE },
      { id: 'org-business', plan: OrgPlan.BUSINESS },
      { id: 'org-pro', plan: OrgPlan.PROFESSIONAL },
    ];
    const orgRepo = makeOrgRepo(orgs);

    const svc = new PreviewRecordingsRetentionService(
      recordings,
      orgRepo,
      makePolicy(),
      makeConfig(),
      makeSweeps(),
    );

    const result = await svc.sweep();

    expect(evictExpired).toHaveBeenCalledTimes(3);
    expect(evictExpired).toHaveBeenNthCalledWith(1, 'org-free', 7);
    expect(evictExpired).toHaveBeenNthCalledWith(2, 'org-business', 365);
    expect(evictExpired).toHaveBeenNthCalledWith(3, 'org-pro', 30);
    expect(result).toEqual({
      orgsProcessed: 3,
      totalEvicted: 6,
      errors: [],
    });
  });

  it('isolates per-org failures and continues processing the rest', async () => {
    const { service: recordings, evictExpired } = makeRecordings();
    evictExpired.mockImplementation(async (orgId: string): Promise<number> => {
      if (orgId === 'org-broken') {
        throw new Error('s3 unreachable');
      }
      return 1;
    });
    const orgs: OrgFixture[] = [
      { id: 'org-first', plan: OrgPlan.FREE },
      { id: 'org-broken', plan: OrgPlan.BUSINESS },
      { id: 'org-third', plan: OrgPlan.ENTERPRISE },
    ];
    const orgRepo = makeOrgRepo(orgs);

    const svc = new PreviewRecordingsRetentionService(
      recordings,
      orgRepo,
      makePolicy(),
      makeConfig(),
      makeSweeps(),
    );

    const result = await svc.sweep();

    expect(evictExpired).toHaveBeenCalledTimes(3);
    expect(evictExpired).toHaveBeenNthCalledWith(1, 'org-first', 7);
    expect(evictExpired).toHaveBeenNthCalledWith(2, 'org-broken', 365);
    expect(evictExpired).toHaveBeenNthCalledWith(3, 'org-third', 365);
    expect(result.orgsProcessed).toBe(3);
    expect(result.totalEvicted).toBe(2);
    expect(result.errors).toEqual([
      { orgId: 'org-broken', message: 's3 unreachable' },
    ]);
  });

  it('is a no-op when there are no orgs', async () => {
    const { service: recordings, evictExpired } = makeRecordings();
    const orgRepo = makeOrgRepo([]);

    const svc = new PreviewRecordingsRetentionService(
      recordings,
      orgRepo,
      makePolicy(),
      makeConfig(),
      makeSweeps(),
    );

    const result = await svc.sweep();

    expect(evictExpired).not.toHaveBeenCalled();
    expect(result).toEqual({
      orgsProcessed: 0,
      totalEvicted: 0,
      errors: [],
    });
  });
});
