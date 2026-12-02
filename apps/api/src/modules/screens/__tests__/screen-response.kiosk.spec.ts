import {
  DEFAULT_SCREEN_CAPABILITIES,
  KIOSK_CAPABILITY_KEYS,
  ScreenDeviceKind,
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreenResponseDto } from '../dto/screen-response.dto';

/**
 * Phase 1 of the interactive-kiosk layer adds `deviceKind` + `capabilities` to
 * the screen read path. These tests pin the mapping and the back-compat
 * defaulting (a row read before the additive migration backfilled defaults).
 */
function buildScreen(overrides: Partial<Screen> = {}): Screen {
  const s = new Screen();
  s.id = '11111111-1111-4111-8111-111111111111';
  s.organizationId = 'org-1';
  s.siteId = 'site-1';
  s.name = 'Lobby';
  s.slug = 'lobby';
  s.orientation = ScreenOrientation.LANDSCAPE;
  s.resolutionW = 1920;
  s.resolutionH = 1080;
  s.deviceKind = ScreenDeviceKind.DISPLAY;
  s.capabilities = {};
  s.status = ScreenStatus.ONLINE;
  s.enabled = true;
  s.isSample = false;
  s.tokenHash = null;
  s.moderationDisabledAt = null;
  s.moderationDisabledReason = null;
  s.lastSeenAt = null;
  s.lastIp = null;
  s.userAgent = null;
  s.currentGroupId = null;
  s.currentPlaylistId = null;
  s.emergencyOverrideUrl = null;
  s.metadata = {};
  s.createdAt = new Date('2026-04-25T00:00:00.000Z');
  s.updatedAt = new Date('2026-04-25T00:00:00.000Z');
  return Object.assign(s, overrides);
}

describe('ScreenResponseDto — kiosk fields', () => {
  it('maps deviceKind + capabilities through from()', () => {
    const screen = buildScreen({
      deviceKind: ScreenDeviceKind.KIOSK,
      capabilities: { touch: true, paymentTerminal: false },
    });

    const dto = ScreenResponseDto.from(screen);

    expect(dto.deviceKind).toBe(ScreenDeviceKind.KIOSK);
    expect(dto.capabilities).toEqual({ touch: true, paymentTerminal: false });
  });

  it('defaults a pre-kiosk screen (undefined columns) to display + empty caps', () => {
    const screen = buildScreen();
    // Simulate a row whose columns predate the additive migration backfill.
    (screen as { deviceKind?: ScreenDeviceKind }).deviceKind = undefined;
    (screen as { capabilities?: unknown }).capabilities = undefined;

    const dto = ScreenResponseDto.from(screen);

    expect(dto.deviceKind).toBe(ScreenDeviceKind.DISPLAY);
    expect(dto.capabilities).toEqual(DEFAULT_SCREEN_CAPABILITIES);
  });

  it('exposes the canonical capability key set', () => {
    expect(KIOSK_CAPABILITY_KEYS).toEqual([
      'touch',
      'printer',
      'paymentTerminal',
      'scanner',
      'nfc',
      'cashDrawer',
    ]);
  });
});

describe('ScreenResponseDto — forceFullscreen', () => {
  it('maps forceFullscreen through from()', () => {
    const dto = ScreenResponseDto.from(buildScreen({ forceFullscreen: true }));
    expect(dto.forceFullscreen).toBe(true);
  });

  it('coerces an undefined column (row read before the additive migration) to false', () => {
    const screen = buildScreen();
    (screen as { forceFullscreen?: boolean }).forceFullscreen = undefined;

    const dto = ScreenResponseDto.from(screen);

    expect(dto.forceFullscreen).toBe(false);
  });

  it('defaults to false on a plain screen', () => {
    const dto = ScreenResponseDto.from(buildScreen({ forceFullscreen: false }));
    expect(dto.forceFullscreen).toBe(false);
  });
});
