import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Socket } from 'socket.io';
import type { ScreenInputEnvelope } from '@vewport/shared-types';
import { ScreensGateway } from '../screens.gateway';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';
import type { KioskService } from '../../../kiosk/kiosk.service';

/**
 * `KIOSK_ENABLED` master kill-switch on the WS ingestion path (kiosk PARKED
 * for launch per ADR 160): with the flag OFF, `kiosk:event` must be acked
 * exactly like an unbound KioskService — `{accepted:false, reason:'kiosk
 * layer not available'}` — WITHOUT invoking the service, even when
 * KioskModule is wired up. With the flag ON the event routes as before.
 */
describe('ScreensGateway — kiosk:event behind KIOSK_ENABLED', () => {
  const SCREEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const SITE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  const SCREEN = {
    id: SCREEN_ID,
    organizationId: ORG_ID,
    siteId: SITE_ID,
  } as unknown as Screen;

  const VALID_PAYLOAD: ScreenInputEnvelope = {
    event: { action: 'order:submit', sourceId: 'submit-button' },
    clientTs: new Date().toISOString(),
  };

  function makeKiosk(): KioskService {
    return {
      handleInputEvent: jest.fn(async () => ({
        siteId: SITE_ID,
        summary: 'Order #12',
        orderId: 'order-1',
        queueNumber: 12,
      })),
    } as unknown as KioskService;
  }

  function buildGateway(opts: { enabled: boolean; kiosk: KioskService }): {
    gateway: ScreensGateway;
    emitKioskActivity: jest.Mock;
  } {
    const config = {
      get: (key: string): unknown => {
        if (key === 'JWT_SECRET') return 'unit-test-secret-which-is-32-bytes-long';
        if (key === 'MAX_TOKEN_AGE_DAYS') return 30;
        if (key === 'KIOSK_ENABLED') return opts.enabled;
        return undefined;
      },
    } as unknown as ConfigService<Record<string, unknown>, true>;
    const gateway = new ScreensGateway(
      {} as unknown as Repository<Screen>,
      {} as unknown as Repository<ScreenHeartbeat>,
      {} as unknown as ScreenPresenceService,
      {} as unknown as PreviewSessionService,
      {} as unknown as OrganizationsService,
      {} as unknown as UsersService,
      {} as unknown as DashboardGateway,
      config,
      undefined, // webhooks (@Optional)
      undefined, // payloadSigner (@Optional)
      opts.kiosk,
      {} as unknown as Repository<VideoWallTile>,
    );
    // The activity fan-out broadcasts over the WS server, which isn't stood
    // up in a unit rig — stub it (same approach as emitStatus elsewhere).
    const emitKioskActivity = jest.fn();
    (
      gateway as unknown as { emitKioskActivity: (...args: unknown[]) => void }
    ).emitKioskActivity = emitKioskActivity;
    return { gateway, emitKioskActivity };
  }

  function makeClient(): Socket {
    return {
      id: 'sock-1',
      data: { screen: SCREEN, role: 'player' },
    } as unknown as Socket;
  }

  it('flag OFF → acks {accepted:false, reason:"kiosk layer not available"} without invoking the service', async () => {
    const kiosk = makeKiosk();
    const { gateway, emitKioskActivity } = buildGateway({ enabled: false, kiosk });

    const ack = await gateway.onKioskEvent(makeClient(), VALID_PAYLOAD);

    expect(ack).toEqual({
      accepted: false,
      serverTime: expect.any(String),
      reason: 'kiosk layer not available',
    });
    expect(kiosk.handleInputEvent).not.toHaveBeenCalled();
    expect(emitKioskActivity).not.toHaveBeenCalled();
  });

  it('flag ON → the event routes into KioskService and acks the outcome', async () => {
    const kiosk = makeKiosk();
    const { gateway, emitKioskActivity } = buildGateway({ enabled: true, kiosk });

    const ack = await gateway.onKioskEvent(makeClient(), VALID_PAYLOAD);

    expect(ack).toEqual({
      accepted: true,
      serverTime: expect.any(String),
      orderId: 'order-1',
      queueNumber: 12,
    });
    expect(kiosk.handleInputEvent).toHaveBeenCalledTimes(1);
    expect(emitKioskActivity).toHaveBeenCalledTimes(1);
  });
});
