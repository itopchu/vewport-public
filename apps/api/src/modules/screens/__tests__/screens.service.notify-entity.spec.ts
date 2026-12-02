import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { EditorEntityUpdate } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { ScreensGateway } from '../gateways/screens.gateway';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/**
 * Unit tests for the Phase 6c editor-presence broadcast
 * {@link ScreensService.notifyEntityUpdated}.
 *
 * The method is flag-gated by REALTIME_LIVE_BINDING (default off — a strict
 * no-op, identical to the rest of the Phase 6 live-binding stack) and, when
 * enabled, resolves the acting user's display name through the gateway and
 * delegates the emit to {@link ScreensGateway.emitEntityUpdated}. No real
 * database / socket: every dependency is a hand-rolled stub, and only the
 * config, gateway resolver, and gateway emit carry behaviour.
 */
describe('ScreensService.notifyEntityUpdated', () => {
  const ORG_ID = '11111111-1111-4111-8111-111111111111';
  const DESIGN_ID = '22222222-2222-4222-8222-222222222222';
  const ACTOR_ID = '33333333-3333-4333-8333-333333333333';

  interface Harness {
    svc: ScreensService;
    emitEntityUpdated: jest.Mock;
    resolveActorName: jest.Mock;
    setFlag: (value: boolean) => void;
  }

  function makeHarness(): Harness {
    let flag = false;
    const get = jest.fn((): boolean => flag);
    const config = { get } as unknown as ConfigService<EnvConfig, true>;

    const emitEntityUpdated = jest.fn((): void => undefined);
    const resolveActorName = jest.fn(
      async (userId: string) => ({ userId, name: 'Ada Lovelace' }),
    );
    const gateway = {
      emitEntityUpdated,
      resolveActorName,
    } as unknown as ScreensGateway;

    const svc = new ScreensService(
      {} as unknown as Repository<Screen>,
      {} as never, // layoutRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      gateway,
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
      config,
      {} as never, // alertRepo (P2)
    );

    return {
      svc,
      emitEntityUpdated,
      resolveActorName,
      setFlag(value: boolean): void {
        flag = value;
      },
    };
  }

  it('is a strict no-op when REALTIME_LIVE_BINDING is off', async () => {
    const { svc, emitEntityUpdated, resolveActorName, setFlag } = makeHarness();
    setFlag(false);

    await svc.notifyEntityUpdated(ORG_ID, 'design', DESIGN_ID, ACTOR_ID);

    expect(resolveActorName).not.toHaveBeenCalled();
    expect(emitEntityUpdated).not.toHaveBeenCalled();
  });

  it('resolves the actor and emits a typed update when the flag is on', async () => {
    const { svc, emitEntityUpdated, resolveActorName, setFlag } = makeHarness();
    setFlag(true);

    await svc.notifyEntityUpdated(ORG_ID, 'design', DESIGN_ID, ACTOR_ID);

    expect(resolveActorName).toHaveBeenCalledTimes(1);
    expect(resolveActorName).toHaveBeenCalledWith(ACTOR_ID);

    expect(emitEntityUpdated).toHaveBeenCalledTimes(1);
    const [orgId, update] = emitEntityUpdated.mock.calls[0] as [
      string,
      EditorEntityUpdate,
    ];
    expect(orgId).toBe(ORG_ID);
    expect(update.kind).toBe('design');
    expect(update.id).toBe(DESIGN_ID);
    expect(update.actor).toEqual({ userId: ACTOR_ID, name: 'Ada Lovelace' });
    // ISO-8601 timestamp.
    expect(typeof update.at).toBe('string');
    expect(new Date(update.at).toISOString()).toBe(update.at);
  });

  it('emits a system update (actor: null) when actorUserId is null — no name resolution', async () => {
    const { svc, emitEntityUpdated, resolveActorName, setFlag } = makeHarness();
    setFlag(true);

    await svc.notifyEntityUpdated(ORG_ID, 'composition', DESIGN_ID, null);

    expect(resolveActorName).not.toHaveBeenCalled();
    expect(emitEntityUpdated).toHaveBeenCalledTimes(1);
    const [, update] = emitEntityUpdated.mock.calls[0] as [
      string,
      EditorEntityUpdate,
    ];
    expect(update.kind).toBe('composition');
    expect(update.actor).toBeNull();
  });

  it('never throws into the caller when the gateway emit fails', async () => {
    const { svc, emitEntityUpdated, setFlag } = makeHarness();
    setFlag(true);
    emitEntityUpdated.mockImplementationOnce((): void => {
      throw new Error('socket server not ready');
    });

    await expect(
      svc.notifyEntityUpdated(ORG_ID, 'design', DESIGN_ID, ACTOR_ID),
    ).resolves.toBeUndefined();
  });
});
