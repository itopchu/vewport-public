import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { FindManyOptions, FindOperator, Repository } from 'typeorm';
import type { ScreenContentPayload } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type {
  ScreenContentIdentity,
  ScreensService,
} from '../../screens/screens.service';
import { ScheduleTickerService } from '../schedule-ticker.service';

/**
 * Performance Plan 3.1 — two-phase tick.
 *
 * Phase 1 runs `resolveContentIdentityForScreen` (cheap: no playlist items /
 * compositions / canvases) and diffs against the Redis snapshot; ONLY on a
 * change does phase 2 run the full `resolveActiveContentForScreen` + push.
 * Each distinct org is preloaded once per tick and threaded into both
 * phases, with fail-open semantics when the preload read errors.
 */
describe('ScheduleTickerService — two-phase tick (Performance Plan 3.1)', () => {
  const CACHE_PREFIX = 'schedule:last-pushed:';

  function makeConfig(): ConfigService<EnvConfig, true> {
    return {
      get: jest.fn((key: string): unknown =>
        key === 'BACKGROUND_SCHEDULERS_ENABLED' ? true : undefined,
      ),
    } as unknown as ConfigService<EnvConfig, true>;
  }

  interface BuildOpts {
    screens: Array<{ id: string; organizationId: string }>;
    orgRows?: Array<{ id: string; suspendedAt: Date | null }>;
    orgFindError?: Error;
    identityByScreen: (screenId: string) => ScreenContentIdentity;
    /** JSON snapshot Redis holds per screen (null = never pushed). */
    snapshotByScreen?: (screenId: string) => string | null;
    fullResolveByScreen?: (screenId: string) => {
      payload: ScreenContentPayload | null;
      scheduleId: string | null;
      nextBoundaryAt: Date | null;
    };
  }

  interface Harness {
    svc: ScheduleTickerService;
    identity: jest.Mock;
    fullResolve: jest.Mock;
    emit: jest.Mock;
    managerFind: jest.Mock;
    redisGet: jest.Mock;
    redisSet: jest.Mock;
  }

  function build(opts: BuildOpts): Harness {
    const identity = jest.fn(
      async (_orgId: string, screenId: string): Promise<ScreenContentIdentity> =>
        opts.identityByScreen(screenId),
    );
    const fullResolve = jest.fn(async (_orgId: string, screenId: string) =>
      opts.fullResolveByScreen
        ? opts.fullResolveByScreen(screenId)
        : { payload: null, scheduleId: null, nextBoundaryAt: null },
    );
    const emit = jest.fn((): void => undefined);
    const screensService = {
      resolveContentIdentityForScreen: identity,
      resolveActiveContentForScreen: fullResolve,
      emitContentUpdatedPayload: emit,
    } as unknown as ScreensService;

    const managerFind = jest.fn(async () => {
      if (opts.orgFindError) throw opts.orgFindError;
      return opts.orgRows ?? [];
    });
    const screenRepo = {
      find: jest.fn(async () => opts.screens),
      findOne: jest.fn(async () => null),
      manager: { find: managerFind },
    };

    const redisGet = jest.fn(async (key: string) => {
      const screenId = key.slice(CACHE_PREFIX.length);
      return opts.snapshotByScreen ? opts.snapshotByScreen(screenId) : null;
    });
    const redisSet = jest.fn(async () => 'OK');
    const redis = { get: redisGet, set: redisSet } as unknown as Redis;

    const svc = new ScheduleTickerService(
      screensService,
      screenRepo as unknown as Repository<Screen>,
      redis,
      makeConfig(),
    );
    return { svc, identity, fullResolve, emit, managerFind, redisGet, redisSet };
  }

  /** Drive one tick directly — deterministic, no fake-timer flushing. */
  async function runTick(svc: ScheduleTickerService): Promise<void> {
    await (svc as unknown as { tick(): Promise<void> }).tick();
  }

  function snapshotOf(identity: ScreenContentIdentity): string {
    return JSON.stringify({
      scheduleId: identity.scheduleId,
      contentKind: identity.contentKind,
      contentId: identity.contentId,
    });
  }

  // ── (a) idle tick: identity phase only ──

  it('idle tick never runs the full resolve, never emits, never rewrites Redis (8 screens)', async () => {
    const screens = Array.from({ length: 8 }, (_, i) => ({
      id: 'screen-' + String(i),
      organizationId: i < 4 ? 'org-a' : 'org-b',
    }));
    const idleIdentity = (screenId: string): ScreenContentIdentity => ({
      scheduleId: null,
      contentKind: 'playlist',
      contentId: 'pl-' + screenId,
      nextBoundaryAt: null,
    });
    const h = build({
      screens,
      orgRows: [
        { id: 'org-a', suspendedAt: null },
        { id: 'org-b', suspendedAt: null },
      ],
      identityByScreen: idleIdentity,
      // Redis already holds exactly what the identity phase computes.
      snapshotByScreen: (screenId) => snapshotOf(idleIdentity(screenId)),
    });

    await runTick(h.svc);

    expect(h.identity).toHaveBeenCalledTimes(8);
    expect(h.fullResolve).not.toHaveBeenCalled();
    expect(h.emit).not.toHaveBeenCalled();
    expect(h.redisSet).not.toHaveBeenCalled();
    // The identity phase received the tick-preloaded org row.
    const [, , identityOpts] = h.identity.mock.calls[0] as [
      string,
      string,
      { org?: Organization },
    ];
    expect(identityOpts.org?.id).toBe('org-a');
  });

  // ── (b) identity change → full resolve + push exactly once ──

  it('an identity change triggers ONE full resolve + push, and the Redis snapshot is written from the FULL result', async () => {
    const payload: ScreenContentPayload = {
      kind: 'playlist',
      playlist: null,
      playlistId: 'pl-full',
      playlistName: 'Full loop',
      assignedAt: '2026-07-21T17:00:00.000Z',
      reason: 'assigned',
    };
    const h = build({
      screens: [{ id: 'screen-1', organizationId: 'org-a' }],
      orgRows: [{ id: 'org-a', suspendedAt: null }],
      identityByScreen: () => ({
        scheduleId: 'sched-2',
        contentKind: 'playlist',
        contentId: 'pl-new',
        nextBoundaryAt: null,
      }),
      snapshotByScreen: () =>
        JSON.stringify({
          scheduleId: 'sched-2',
          contentKind: 'playlist',
          contentId: 'pl-old',
        }),
      // The full result deliberately differs from the identity tuple to
      // prove the snapshot's source of truth is the FULL resolve (in
      // production the tuples agree; a mid-tick content move self-heals
      // next tick precisely because the full result wins the write).
      fullResolveByScreen: () => ({
        payload,
        scheduleId: 'sched-2',
        nextBoundaryAt: null,
      }),
    });

    await runTick(h.svc);

    expect(h.fullResolve).toHaveBeenCalledTimes(1);
    expect(h.emit).toHaveBeenCalledTimes(1);
    expect(h.emit).toHaveBeenCalledWith('screen-1', payload);
    expect(h.redisSet).toHaveBeenCalledTimes(1);
    expect(h.redisSet).toHaveBeenCalledWith(
      CACHE_PREFIX + 'screen-1',
      JSON.stringify({
        scheduleId: 'sched-2',
        contentKind: 'playlist',
        contentId: 'pl-full',
      }),
      'EX',
      24 * 60 * 60,
    );
    // The full phase received the preloaded org too.
    const [, , fullOpts] = h.fullResolve.mock.calls[0] as [
      string,
      string,
      { org?: Organization },
    ];
    expect(fullOpts.org?.id).toBe('org-a');
  });

  it('first sight (no snapshot) runs the full resolve; a null payload writes the snapshot without emitting', async () => {
    const h = build({
      screens: [{ id: 'screen-1', organizationId: 'org-a' }],
      orgRows: [{ id: 'org-a', suspendedAt: null }],
      identityByScreen: () => ({
        scheduleId: null,
        contentKind: null,
        contentId: null,
        nextBoundaryAt: null,
      }),
      snapshotByScreen: () => null,
      fullResolveByScreen: () => ({
        payload: null,
        scheduleId: null,
        nextBoundaryAt: null,
      }),
    });

    await runTick(h.svc);

    expect(h.fullResolve).toHaveBeenCalledTimes(1);
    expect(h.emit).not.toHaveBeenCalled();
    expect(h.redisSet).toHaveBeenCalledWith(
      CACHE_PREFIX + 'screen-1',
      JSON.stringify({ scheduleId: null, contentKind: null, contentId: null }),
      'EX',
      24 * 60 * 60,
    );
  });

  // ── (d) org preload: one deduped query per tick ──

  it('loads each distinct org ONCE per tick for N screens sharing an org', async () => {
    const screens = Array.from({ length: 5 }, (_, i) => ({
      id: 'screen-' + String(i),
      organizationId: 'org-a',
    }));
    const idleIdentity = (screenId: string): ScreenContentIdentity => ({
      scheduleId: null,
      contentKind: 'playlist',
      contentId: 'pl-' + screenId,
      nextBoundaryAt: null,
    });
    const h = build({
      screens,
      orgRows: [{ id: 'org-a', suspendedAt: null }],
      identityByScreen: idleIdentity,
      snapshotByScreen: (screenId) => snapshotOf(idleIdentity(screenId)),
    });

    await runTick(h.svc);

    expect(h.managerFind).toHaveBeenCalledTimes(1);
    const [, findOpts] = h.managerFind.mock.calls[0] as [
      unknown,
      FindManyOptions<Organization>,
    ];
    const idOperator = (findOpts.where as { id: FindOperator<string> }).id;
    expect(idOperator.value).toEqual(['org-a']);
    // Every per-screen evaluation reused the single preloaded row.
    for (const call of h.identity.mock.calls) {
      const [, , callOpts] = call as [string, string, { org?: Organization }];
      expect(callOpts.org?.id).toBe('org-a');
    }
  });

  // ── (e) preload failure fails open ──

  it('a failing org preload falls back to per-screen lookups (org undefined) and the tick continues', async () => {
    const idleIdentity = (screenId: string): ScreenContentIdentity => ({
      scheduleId: null,
      contentKind: 'playlist',
      contentId: 'pl-' + screenId,
      nextBoundaryAt: null,
    });
    const h = build({
      screens: [{ id: 'screen-1', organizationId: 'org-a' }],
      orgFindError: new Error('db hiccup'),
      identityByScreen: idleIdentity,
      snapshotByScreen: (screenId) => snapshotOf(idleIdentity(screenId)),
    });

    await expect(runTick(h.svc)).resolves.toBeUndefined();

    expect(h.identity).toHaveBeenCalledTimes(1);
    const [, , identityOpts] = h.identity.mock.calls[0] as [
      string,
      string,
      { org?: Organization },
    ];
    expect(identityOpts.org).toBeUndefined();
  });
});
