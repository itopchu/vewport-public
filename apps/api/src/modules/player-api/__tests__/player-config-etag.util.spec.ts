import 'reflect-metadata';
import { ScreenOrientation, ScreenStatus } from '@vewport/shared-types';
import type { ActiveSchedule } from '@vewport/shared-types';
import type { PlayerConfigDto } from '../dto/player-config.dto';
import {
  computeConfigEtag,
  ifNoneMatchSatisfied,
} from '../player-config-etag.util';

/**
 * Unit tests for the player-config ETag util (Session 6.8 player efficiency).
 *
 * The two properties that matter:
 *   1. The ETag tracks CONTENT identity and ignores the per-build volatile
 *      `activeSchedule.resolvedAt` (else it would change every second and a
 *      304 would never fire).
 *   2. If-None-Match matching follows RFC 9110 weak comparison (W/ prefix,
 *      comma lists, `*`).
 */

function makeConfig(overrides: Partial<PlayerConfigDto> = {}): PlayerConfigDto {
  const base: PlayerConfigDto = {
    screen: {
      id: 'screen-1',
      slug: 'lobby-1',
      name: 'Lobby',
      orientation: ScreenOrientation.LANDSCAPE,
      resolutionW: 1920,
      resolutionH: 1080,
      status: ScreenStatus.ONLINE,
    },
    organization: {
      id: 'org-1',
      name: 'Acme',
      branding: null,
    },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeKioskApp: null,
    orgFonts: [],
    orgWidgetPlugins: [],
    activeDesign: {
      id: 'design-1',
      name: 'Welcome',
      canvasData: {
        version: 1,
        width: 1920,
        height: 1080,
        backgroundColor: '#000000',
        canvasJSON: { version: '6.0.0', objects: [] },
        layerConfig: [],
        animationConfig: {},
        animations: null,
        metadata: { lastModified: '2026-01-01T00:00:00.000Z', engineVersion: 'test' },
      },
    },
    activePlaylist: null,
    activeLivestreamUrl: null,
    activeVideoWall: null,
    activeSchedule: null,
    showWatermark: false,
    disconnectPinRequired: false,
    playbackLock: null,
  };
  return { ...base, ...overrides };
}

describe('full payload config identity', () => {
  it('ignores the resolved payload timestamp while retaining the program', () => {
    const first = makeConfig({ lastContent: { kind: 'sleep', assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' } });
    const second = makeConfig({ lastContent: { kind: 'sleep', assignedAt: '2026-11-04T01:00:00Z', reason: 'assigned' } });
    expect(computeConfigEtag(first, 'token')).toBe(computeConfigEtag(second, 'token'));
    expect(computeConfigEtag(first, 'token')).not.toBe(computeConfigEtag(makeConfig(), 'token'));
  });
  it('changes identity when livestream sound changes', () => {
    const common = { kind: 'livestream' as const, url: 'https://example.com/emergency.mp4', assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' as const };
    expect(computeConfigEtag(makeConfig({ lastContent: { ...common, withSound: true } }), 'token')).not.toBe(computeConfigEtag(makeConfig({ lastContent: { ...common, withSound: false } }), 'token'));
  });
});

describe('computeConfigEtag', () => {
  it('tracks delivery profile, mode, size and data needs even when the widget URL is stable', () => {
    const plugin = { id: 'plugin', slug: 'fixture', version: '1.0.0', entryUrl: 'https://fixture.invalid/m/runtime', deliveryProfile: 'isolated-v1' as const, mode: 'sandboxed' as const, size: { w: 300, h: 200 }, dataNeeds: ['weather' as const] };
    const baseline = computeConfigEtag(makeConfig({ orgWidgetPlugins: [plugin] }), 'token');
    const changes = [
      { ...plugin, deliveryProfile: 'reinstall-required' as const },
      { ...plugin, mode: 'declarative' as const },
      { ...plugin, size: { w: 400, h: 200 } },
      { ...plugin, dataNeeds: ['rss' as const] },
    ];
    for (const changed of changes) expect(computeConfigEtag(makeConfig({ orgWidgetPlugins: [changed] }), 'token')).not.toBe(baseline);
  });
  it('is deterministic for identical content', () => {
    expect(computeConfigEtag(makeConfig(), 'presign')).toBe(
      computeConfigEtag(makeConfig(), 'presign'),
    );
  });

  it('has the weak W/"cfg-…" shape', () => {
    expect(computeConfigEtag(makeConfig(), 'presign')).toMatch(/^W\/"cfg-[0-9a-f]{40}"$/);
  });

  it('ignores activeSchedule.resolvedAt (per-build volatile metadata)', () => {
    const schedA: ActiveSchedule = {
      id: 's1',
      name: 'Morning',
      resolvedAt: '2026-06-13T08:00:00.000Z',
      nextBoundaryAt: '2026-06-13T12:00:00.000Z',
    };
    const schedB: ActiveSchedule = {
      ...schedA,
      resolvedAt: '2026-06-13T08:00:05.000Z', // 5s later — same content
    };
    expect(computeConfigEtag(makeConfig({ activeSchedule: schedA }), 'token')).toBe(
      computeConfigEtag(makeConfig({ activeSchedule: schedB }), 'token'),
    );
  });

  it('changes when the schedule boundary (real content) changes', () => {
    const a: ActiveSchedule = {
      id: 's1', name: 'Morning',
      resolvedAt: '2026-06-13T08:00:00.000Z',
      nextBoundaryAt: '2026-06-13T12:00:00.000Z',
    };
    const b: ActiveSchedule = { ...a, nextBoundaryAt: '2026-06-13T18:00:00.000Z' };
    expect(computeConfigEtag(makeConfig({ activeSchedule: a }), 'token')).not.toBe(
      computeConfigEtag(makeConfig({ activeSchedule: b }), 'token'),
    );
  });

  it('changes when the active design changes', () => {
    const a = computeConfigEtag(makeConfig(), 'token');
    const b = computeConfigEtag(
      makeConfig({ activeDesign: { ...makeConfig().activeDesign!, id: 'design-2' } }),
      'token',
    );
    expect(a).not.toBe(b);
  });

  it('changes when the delivery mode flips (presign↔token)', () => {
    expect(computeConfigEtag(makeConfig(), 'presign')).not.toBe(
      computeConfigEtag(makeConfig(), 'token'),
    );
  });

  it('changes when the watermark/playback-lock state changes', () => {
    expect(computeConfigEtag(makeConfig({ showWatermark: false }), 'token')).not.toBe(
      computeConfigEtag(makeConfig({ showWatermark: true }), 'token'),
    );
  });

  it('changes when forceFullscreen appears on the screen block (operator toggle busts the 304)', () => {
    const withFlag = makeConfig({
      screen: { ...makeConfig().screen, forceFullscreen: true },
    });
    expect(computeConfigEtag(makeConfig(), 'token')).not.toBe(
      computeConfigEtag(withFlag, 'token'),
    );
  });

  it('omit-when-false: a screen block WITHOUT the field hashes identically to the pre-feature shape', () => {
    // The builder OMITS forceFullscreen for a default-false screen, so
    // deploying the feature must not invalidate the fleet's cached ETags.
    const preFeature = makeConfig(); // shape minted before the field existed
    const postFeatureDefaultFalse = makeConfig({
      screen: { ...makeConfig().screen },
    });
    expect(computeConfigEtag(preFeature, 'token')).toBe(
      computeConfigEtag(postFeatureDefaultFalse, 'token'),
    );
  });
});

describe('ifNoneMatchSatisfied', () => {
  const etag = 'W/"cfg-abc123"';

  it('is false when the header is absent', () => {
    expect(ifNoneMatchSatisfied(undefined, etag)).toBe(false);
  });

  it('is true for an exact match', () => {
    expect(ifNoneMatchSatisfied('W/"cfg-abc123"', etag)).toBe(true);
  });

  it('matches weakly regardless of the W/ prefix on either side', () => {
    expect(ifNoneMatchSatisfied('"cfg-abc123"', etag)).toBe(true);
    expect(ifNoneMatchSatisfied('W/"cfg-abc123"', '"cfg-abc123"')).toBe(true);
  });

  it('matches one entry inside a comma-separated list (with whitespace)', () => {
    expect(ifNoneMatchSatisfied('"other", W/"cfg-abc123" , "more"', etag)).toBe(true);
  });

  it('is true for the * wildcard', () => {
    expect(ifNoneMatchSatisfied('*', etag)).toBe(true);
  });

  it('is false for a non-matching value', () => {
    expect(ifNoneMatchSatisfied('W/"cfg-zzz999"', etag)).toBe(false);
  });
});
