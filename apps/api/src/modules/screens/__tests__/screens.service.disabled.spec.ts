import 'reflect-metadata';
import type { Repository } from 'typeorm';
import { ScreensService } from '../screens.service';
import type { Screen } from '../entities/screen.entity';

/**
 * P1.1f — a disabled screen must render NOTHING (the `sleep` blank arm),
 * overriding every content arm including the emergency override. This is the
 * "disabling a screen doesn't take effect" fix: the operator switch now reaches
 * the device, not just the dashboard. Only an EXPLICIT `enabled === false`
 * blanks — an undefined/true screen resolves content as before.
 */
describe('ScreensService.resolveActiveContentForScreen — disabled screen blanks', () => {
  const ORG = 'org-1';
  const SID = 'screen-1';

  function buildService(screen: Screen | null): ScreensService {
    const screenRepo = {
      findOne: async (): Promise<Screen | null> => screen,
    } as unknown as Repository<Screen>;
    // The disabled gate and the emergency-override arm both return before any
    // other collaborator is touched, so the remaining 10 deps are inert stubs.
    // Constructor order mirrors screens.service.screen-content.spec.ts.
    return new ScreensService(
      screenRepo,
      {} as never, // layoutRepo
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
      {} as never, // config
      {} as never, // alertRepo (P2)
    );
  }

  function makeScreen(overrides: Partial<Screen>): Screen {
    return {
      id: SID,
      organizationId: ORG,
      enabled: true,
      emergencyOverrideUrl: null,
      currentPlaylistId: null,
      ...overrides,
    } as unknown as Screen;
  }

  it('returns the sleep blank payload when enabled === false (even with an emergency override set)', async () => {
    const screen = makeScreen({
      enabled: false,
      emergencyOverrideUrl: 'https://example.com/alert',
    });
    const service = buildService(screen);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('sleep');
    expect(result.scheduleId).toBeNull();
  });

  it('does NOT blank when enabled is true (emergency override still wins)', async () => {
    const screen = makeScreen({
      enabled: true,
      emergencyOverrideUrl: 'https://example.com/alert',
    });
    const service = buildService(screen);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('livestream');
  });

  it('does NOT blank when enabled is undefined (legacy fixture safety)', async () => {
    const screen = makeScreen({
      enabled: undefined as unknown as boolean,
      emergencyOverrideUrl: 'https://example.com/alert',
    });
    const service = buildService(screen);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('livestream');
  });

  // ── Workstream E — platform moderation rides the same blackout ──

  it('returns the sleep blank payload when moderationDisabledAt is set (even with an emergency override)', async () => {
    const screen = makeScreen({
      enabled: true,
      moderationDisabledAt: new Date('2026-06-12T00:00:00Z'),
      moderationDisabledReason: 'reported content',
      emergencyOverrideUrl: 'https://example.com/alert',
    });
    const service = buildService(screen);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('sleep');
    expect(result.scheduleId).toBeNull();
  });

  it('does NOT blank when moderationDisabledAt is undefined (legacy fixture safety)', async () => {
    const screen = makeScreen({
      enabled: true,
      moderationDisabledAt: undefined as unknown as Date | null,
      emergencyOverrideUrl: 'https://example.com/alert',
    });
    const service = buildService(screen);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('livestream');
  });
});

/**
 * Workstream E — a SUSPENDED org's screens black out through the resolver
 * itself (not just the config builder), so every push path (schedule
 * ticker, fan-outs) lands on the blackout. A failed/absent org lookup
 * fails OPEN: a transient read error must never blank a healthy fleet.
 */
describe('ScreensService.resolveActiveContentForScreen — suspended org blanks', () => {
  const ORG = 'org-1';
  const SID = 'screen-1';

  function buildService(
    screen: Screen | null,
    organizations: unknown,
  ): ScreensService {
    const screenRepo = {
      findOne: async (): Promise<Screen | null> => screen,
    } as unknown as Repository<Screen>;
    return new ScreensService(
      screenRepo,
      {} as never, // layoutRepo
      organizations as never,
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
      {} as never, // config
      {} as never, // alertRepo (P2)
    );
  }

  const baseScreen = {
    id: SID,
    organizationId: ORG,
    enabled: true,
    moderationDisabledAt: null,
    emergencyOverrideUrl: 'https://example.com/alert',
    emergencyOverrideAlertId: null,
    currentPlaylistId: null,
  } as unknown as Screen;

  it('returns the sleep blank payload when the org is suspended', async () => {
    const organizations = {
      findById: jest.fn(async () => ({
        id: ORG,
        suspendedAt: new Date('2026-06-12T00:00:00Z'),
      })),
    };
    const service = buildService(baseScreen, organizations);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('sleep');
    expect(organizations.findById).toHaveBeenCalledWith(ORG);
  });

  it('resolves content normally when the org is not suspended', async () => {
    const organizations = {
      findById: jest.fn(async () => ({ id: ORG, suspendedAt: null })),
    };
    const service = buildService(baseScreen, organizations);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('livestream');
  });

  it('fails OPEN when the org lookup throws (never blanks a healthy fleet)', async () => {
    const organizations = {
      findById: jest.fn(async () => {
        throw new Error('db hiccup');
      }),
    };
    const service = buildService(baseScreen, organizations);
    const result = await service.resolveActiveContentForScreen(ORG, SID);
    expect(result.payload?.kind).toBe('livestream');
  });
});
