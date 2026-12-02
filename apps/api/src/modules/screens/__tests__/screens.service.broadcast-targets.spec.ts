import type { FindManyOptions, Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * ADR 171 — an `AlertScope.ALL` broadcast targets EVERY screen in the org,
 * sample placeholders included. The isSample exclusion that used to live here
 * was a safety gap: at the time a sample screen could host a real paired
 * device without losing the flag. ADR 172 (adopt-on-pair) has since closed
 * that state for NEW pairs — a mint now flips isSample in the same save — but
 * the org-wide target set stays: the resolver's alert arm is priority 0 for
 * any screen, an unpaired placeholder takes the pointer harmlessly, and
 * legacy sample-with-token rows from before ADR 172 must never be
 * unreachable by an emergency broadcast. This spec pins the where clause to
 * organizationId ONLY (tenant isolation intact, no isSample).
 */
describe('ScreensService — listBroadcastTargetScreenIds (ADR 171)', () => {
  const ORG_ID = 'org-1';
  const REAL_ID = '11111111-1111-4111-8111-111111111111';
  const SAMPLE_ID = '22222222-2222-4222-8222-222222222222';

  function makeSvc(rows: Array<Pick<Screen, 'id'>>): {
    svc: ScreensService;
    find: jest.Mock;
  } {
    const find = jest.fn(async () => rows);
    const screenRepo = { find };
    const config = { get: jest.fn(() => false) };
    const svc = new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      {} as never, // schedulesLookup
      {} as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      config as never, // config
      {} as never, // alertRepo
    );
    return { svc, find };
  }

  it('targets EVERY screen in the org — sample placeholders included', async () => {
    const { svc, find } = makeSvc([{ id: REAL_ID }, { id: SAMPLE_ID }]);

    const ids = await svc.listBroadcastTargetScreenIds(ORG_ID);

    expect(ids).toEqual([REAL_ID, SAMPLE_ID]);
    expect(find).toHaveBeenCalledTimes(1);
    const opts = find.mock.calls[0][0] as FindManyOptions<Screen>;
    // Org-scoped ONLY: tenant isolation unchanged, and NO isSample exclusion —
    // a sample screen may host a real paired device (ADR 171).
    expect(opts.where).toEqual({ organizationId: ORG_ID });
    expect(opts.where).not.toHaveProperty('isSample');
  });

  it('returns an empty list for an org with no screens (the zero-target 400 belongs to AlertsService)', async () => {
    const { svc } = makeSvc([]);
    await expect(svc.listBroadcastTargetScreenIds(ORG_ID)).resolves.toEqual([]);
  });
});
