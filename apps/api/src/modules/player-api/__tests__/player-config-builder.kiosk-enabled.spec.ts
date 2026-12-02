import 'reflect-metadata';
import { PlayerConfigBuilder } from '../player-config.builder';
import type { Screen } from '../../screens/entities/screen.entity';

/**
 * `KIOSK_ENABLED` master kill-switch on the player overlay path (kiosk PARKED
 * for launch per ADR 160): with the flag OFF, {@link
 * PlayerConfigBuilder.resolveActiveKioskApp} must resolve null WITHOUT even
 * querying `kiosk_apps` — a device with a bound kiosk app then falls through
 * to the existing "running plain signage" path, its binding untouched. With
 * the flag ON, the bound app resolves as before.
 */
describe('PlayerConfigBuilder.resolveActiveKioskApp — KIOSK_ENABLED flag gate', () => {
  const APP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  const SCREEN = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    organizationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    siteId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    currentKioskAppId: APP_ID,
  } as unknown as Screen;

  const APP_ROW = {
    id: APP_ID,
    name: 'Order kiosk',
    source: 'url',
    app_url: 'https://kiosk.example.com/app',
    template_id: null,
    theme: null,
    interactive: true,
    allow_forms: false,
    required_capabilities: null,
    catalog_id: null,
    idle_timeout_sec: 60,
  };

  function makeBuilder(enabled: boolean): {
    builder: PlayerConfigBuilder;
    query: jest.Mock;
  } {
    const query = jest.fn(async () => [APP_ROW]);
    const screenRepo = { manager: { query } };
    const config = {
      get: jest.fn((key: string): unknown =>
        key === 'KIOSK_ENABLED' ? enabled : undefined,
      ),
    };
    const builder = new PlayerConfigBuilder(
      screenRepo as never,
      {} as never, // designRepo — unused on this path
      {} as never, // playlistsService — unused on this path
      config as never,
      { listOrgFonts: jest.fn(async () => []) } as never, // fonts (ADR 179)
      { listForPlayer: jest.fn(async () => []) } as never, // widgetPlugins (ADR 183)
    );
    return { builder, query };
  }

  it('flag OFF → resolves null without querying kiosk_apps, even with a bound app', async () => {
    const { builder, query } = makeBuilder(false);

    const resolved = await builder.resolveActiveKioskApp(SCREEN);

    expect(resolved).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it('flag ON → the bound app resolves as before', async () => {
    const { builder, query } = makeBuilder(true);

    const resolved = await builder.resolveActiveKioskApp(SCREEN);

    expect(resolved).not.toBeNull();
    expect(resolved?.id).toBe(APP_ID);
    expect(resolved?.appUrl).toBe('https://kiosk.example.com/app');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
