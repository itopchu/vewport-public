import { describe, expect, it } from 'vitest';
import {
  ScreenDeviceKind,
  ScreenOrientation,
  ScreenStatus,
  type PlayerConfig,
  type Screen,
} from '@vewport/shared-types';
import { isTileConfig, isTileScreen } from '../deviceKind';

/**
 * Video-wall full fork Phase 4 — the tile discriminant. `deviceKind === 'tile'`
 * (a raw string literal OUTSIDE the ScreenDeviceKind enum) ⇒ tile; absent /
 * 'display' / 'kiosk' / anything else ⇒ screen. A tile must never be inferred by
 * omission.
 */

function makeScreen(deviceKind?: string): Screen {
  return {
    id: 'screen-1',
    organizationId: 'org-1',
    name: 'Lobby',
    slug: 'lobby-1',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    // `deviceKind` is typed `ScreenDeviceKind | undefined`; the wire value
    // 'tile' is intentionally outside the enum, so cast through the field's
    // declared type for the fixture.
    deviceKind: deviceKind as Screen['deviceKind'],
    status: ScreenStatus.ONLINE,
    isSample: false,
    enabled: true,
    lastSeenAt: null,
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
  } as Screen;
}

function makeConfig(deviceKind?: string): PlayerConfig {
  return {
    screen: makeScreen(deviceKind),
    organization: { id: 'org-1', name: 'Acme', branding: null },
    heartbeatIntervalSeconds: 30,
    wsNamespace: '/screens',
    activeDesign: null,
    activePlaylist: null,
    activeLivestreamUrl: null,
    activeVideoWall: null,
    activeSchedule: null,
    showWatermark: false,
    disconnectPinRequired: false,
    playbackLock: null,
  };
}

describe('isTileScreen / isTileConfig', () => {
  it('is TRUE when deviceKind === "tile"', () => {
    expect(isTileScreen(makeScreen('tile'))).toBe(true);
    expect(isTileConfig(makeConfig('tile'))).toBe(true);
  });

  it('is FALSE when deviceKind is absent (a normal screen)', () => {
    expect(isTileScreen(makeScreen(undefined))).toBe(false);
    expect(isTileConfig(makeConfig(undefined))).toBe(false);
  });

  it('is FALSE for "display"', () => {
    expect(isTileScreen(makeScreen(ScreenDeviceKind.DISPLAY))).toBe(false);
    expect(isTileConfig(makeConfig(ScreenDeviceKind.DISPLAY))).toBe(false);
  });

  it('is FALSE for "kiosk"', () => {
    expect(isTileScreen(makeScreen(ScreenDeviceKind.KIOSK))).toBe(false);
    expect(isTileConfig(makeConfig(ScreenDeviceKind.KIOSK))).toBe(false);
  });

  it('is FALSE for an unknown future value (never inferred by omission)', () => {
    expect(isTileScreen(makeScreen('hologram'))).toBe(false);
  });
});
