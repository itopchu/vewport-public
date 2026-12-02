import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import {
  VIDEOWALL_TICK_EVENT,
  type VideoWallTick,
} from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import type { Server } from 'socket.io';
import { ScreensGateway } from '../screens.gateway';
import type { PreviewSessionService } from '../../services/preview-session.service';
import type { Screen } from '../../entities/screen.entity';
import type { ScreenHeartbeat } from '../../entities/screen-heartbeat.entity';
import type { VideoWallTile } from '../../../video-walls/entities/video-wall-tile.entity';
import type { ScreenPresenceService } from '../screen-presence.service';
import type { OrganizationsService } from '../../../organizations/organizations.service';
import type { UsersService } from '../../../users/users.service';
import type { DashboardGateway } from '../dashboard.gateway';
import { videoWallRoom } from '../screen-room.util';

/**
 * Phase 8 — {@link ScreensGateway.emitVideoWallTick}. Captures the
 * `server.to(room).emit(event, payload)` chain to assert the tick is
 * fanned to exactly the `videowall:<id>` room with the exact event +
 * payload. No real Socket.IO server.
 */
describe('ScreensGateway.emitVideoWallTick', () => {
  const WALL_ID = '33333333-3333-4333-8333-333333333333';

  interface Capture {
    rooms: string[];
    emits: Array<{ event: string; payload: unknown }>;
  }

  function buildGateway(): { gateway: ScreensGateway; capture: Capture } {
    const capture: Capture = { rooms: [], emits: [] };
    const emitChain = {
      emit(event: string, payload: unknown): void {
        capture.emits.push({ event, payload });
      },
    };
    const server = {
      to(room: string): typeof emitChain {
        capture.rooms.push(room);
        return emitChain;
      },
    } as unknown as Server;

    const config = {
      get(key: string): unknown {
        if (key === 'JWT_SECRET') return 'x'.repeat(32);
        if (key === 'MAX_TOKEN_AGE_DAYS') return 90;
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
      undefined, // kiosk (@Optional)
      {} as unknown as Repository<VideoWallTile>,
    );
    Object.defineProperty(gateway, 'server', {
      value: server,
      writable: true,
      configurable: true,
    });

    return { gateway, capture };
  }

  it('emits videowall:tick to exactly the wall room with the exact payload', () => {
    const { gateway, capture } = buildGateway();
    const tick: VideoWallTick = {
      videoWallId: WALL_ID,
      serverTimeMs: 1_700_000_000_000,
      regions: [
        {
          zoneId: 'zone-1',
          playlistId: 'pl-1',
          currentItemIndex: 2,
          itemStartedAtMs: 1_700_000_000_000 - 4_000,
        },
      ],
    };

    gateway.emitVideoWallTick(WALL_ID, tick);

    expect(capture.rooms).toEqual([videoWallRoom(WALL_ID)]);
    expect(capture.emits).toHaveLength(1);
    expect(capture.emits[0]?.event).toBe(VIDEOWALL_TICK_EVENT);
    expect(capture.emits[0]?.payload).toEqual(tick);
  });
});
