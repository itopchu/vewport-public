import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import {
  EDITOR_ENTITY_UPDATED_EVENT,
  type EditorEntityUpdate,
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
import { orgStatusRoom } from '../screen-room.util';

/**
 * Phase 6c — editor-presence broadcast {@link ScreensGateway.emitEntityUpdated}.
 *
 * The method mirrors the cross-namespace fan-out in `emitStatus`: it pushes
 * the typed `entity:updated` through the root server's `/dashboard` namespace
 * into the editing user's `orgStatusRoom`. We capture the
 * `of(ns).to(room).emit(event, payload)` chain to assert the exact namespace,
 * room, event name, and payload — no real Socket.IO server.
 */
describe('ScreensGateway.emitEntityUpdated', () => {
  const ORG_ID = '11111111-1111-4111-8111-111111111111';
  const DESIGN_ID = '22222222-2222-4222-8222-222222222222';

  interface Capture {
    namespaces: string[];
    rooms: string[];
    emits: Array<{ event: string; payload: unknown }>;
  }

  function buildGateway(): { gateway: ScreensGateway; capture: Capture } {
    const capture: Capture = { namespaces: [], rooms: [], emits: [] };

    const emitChain = {
      emit(event: string, payload: unknown): void {
        capture.emits.push({ event, payload });
      },
    };
    const toChain = {
      to(room: string): typeof emitChain {
        capture.rooms.push(room);
        return emitChain;
      },
    };
    const rootServer = {
      of(ns: string): typeof toChain {
        capture.namespaces.push(ns);
        return toChain;
      },
    } as unknown as Server;

    const config = {
      get(): unknown {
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
    Object.defineProperty(gateway, 'rootServer', {
      value: rootServer,
      writable: true,
      configurable: true,
    });

    return { gateway, capture };
  }

  it('emits entity:updated to the /dashboard org room with the exact payload', () => {
    const { gateway, capture } = buildGateway();
    const update: EditorEntityUpdate = {
      kind: 'design',
      id: DESIGN_ID,
      actor: { userId: 'user-1', name: 'Ada Lovelace' },
      at: '2026-05-30T21:00:00.000Z',
    };

    gateway.emitEntityUpdated(ORG_ID, update);

    expect(capture.namespaces).toEqual(['/dashboard']);
    expect(capture.rooms).toEqual([orgStatusRoom(ORG_ID)]);
    expect(capture.emits).toHaveLength(1);
    expect(capture.emits[0]?.event).toBe(EDITOR_ENTITY_UPDATED_EVENT);
    expect(capture.emits[0]?.payload).toEqual(update);
  });

  it('is a no-op (does not throw) when the root server is not yet wired', () => {
    const { gateway, capture } = buildGateway();
    // Simulate the pre-init race: no root server attached.
    Object.defineProperty(gateway, 'rootServer', {
      value: undefined,
      writable: true,
      configurable: true,
    });
    const update: EditorEntityUpdate = {
      kind: 'composition',
      id: DESIGN_ID,
      actor: null,
      at: '2026-05-30T21:00:00.000Z',
    };

    expect(() => gateway.emitEntityUpdated(ORG_ID, update)).not.toThrow();
    expect(capture.emits).toHaveLength(0);
  });
});
