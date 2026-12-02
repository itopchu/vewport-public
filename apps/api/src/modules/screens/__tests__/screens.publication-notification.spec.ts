import { NotFoundException } from '@nestjs/common';
import type { Server } from 'socket.io';
import type { EntityManager } from 'typeorm';
import { Organization } from '../../organizations/entities/organization.entity';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { Screen } from '../entities/screen.entity';
import { orgStatusRoom, screenRoom } from '../gateways/screen-room.util';
import { ScreensGateway } from '../gateways/screens.gateway';
import { ScreensService, type ResolveScreenContentOptions, type ScreenContentIdentity } from '../screens.service';

const NOW = Date.parse('2030-01-01T12:00:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';
const SCREEN = '22222222-2222-4222-8222-222222222222';
const BASE = '33333333-3333-4333-8333-333333333333';
const OTHER_ORG = '44444444-4444-4444-8444-444444444444';
const OTHER_SCREEN = '55555555-5555-4555-8555-555555555555';
const OTHER_PLAYLIST = '66666666-6666-4666-8666-666666666666';
type Lookup = { where: Record<string, unknown> };
interface Emission { namespace: string; room: string; event: string; payload: unknown }
function matches(row: object, where: Record<string, unknown>): boolean {
  const values = row as Record<string, unknown>;
  return Object.entries(where).every(([key, value]) => values[key] === value);
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(accept => { resolve = accept; });
  return { promise, resolve };
}
async function flush(): Promise<void> { for (let turn = 0; turn < 24; turn++) await Promise.resolve(); }

/** Real new methods, with domain/Socket.IO boundaries only; no constructor timers or sockets. */
function fixture(cachePresent = true) {
  const events: Emission[] = [], trace: string[] = [];
  const org: Organization = Object.assign(new Organization(), { id: ORG, suspendedAt: null });
  const screen: Screen = Object.assign(new Screen(), { id: SCREEN, organizationId: ORG, currentPlaylistId: BASE,
    enabled: false, moderationDisabledAt: new Date(NOW) });
  const screens = [screen, Object.assign(new Screen(), { id: OTHER_SCREEN, organizationId: OTHER_ORG, currentPlaylistId: OTHER_PLAYLIST })];
  const playlist = Object.assign(new Playlist(), { id: BASE, organizationId: ORG, name: 'Owned base binding' });
  const playlists = [playlist, Object.assign(new Playlist(), { id: OTHER_PLAYLIST, organizationId: OTHER_ORG, name: 'Private foreign name' })];
  const findOrg = jest.fn(async (_orgId: string) => { trace.push('org'); return org; });
  const findScreen = jest.fn(async ({ where }: Lookup) => { trace.push('screen'); return screens.find(row => matches(row, where)) ?? null; });
  const findPlaylist = jest.fn(async ({ where }: Lookup) => { trace.push('playlist'); return playlists.find(row => matches(row, where)) ?? null; });
  const invalidate = jest.fn(async (_orgId: string, _screenId: string): Promise<void> => { trace.push('cache-confirmed'); });
  const to = (namespace: string, room: string) => ({ emit: (event: string, payload: unknown): void => {
    trace.push('emit:' + event); events.push({ namespace, room, event, payload });
  } });
  const root = { of: (namespace: string) => ({ to: (room: string) => to(namespace, room) }) } as unknown as Server;
  const namespace = { to: (room: string) => to('/screens', room) } as unknown as Server;
  const gateway = Object.create(ScreensGateway.prototype) as ScreensGateway;
  Object.defineProperties(gateway, {
    organizations: { value: { findById: findOrg } },
    screenRepo: { value: { findOne: findScreen, manager: { getRepository: (target: unknown) => {
      if (target !== Playlist) throw new Error('Unexpected relay repository'); return { findOne: findPlaylist };
    } } } },
    configEtagCache: { value: cachePresent ? { invalidateForPublication: invalidate } : undefined },
    widgetPluginRefreshGeneration: { value: 0, writable: true },
    server: { value: namespace, writable: true }, rootServer: { value: root, writable: true },
  });
  const manager = { queryRunner: { isTransactionActive: true } } as unknown as EntityManager;
  let identity: ScreenContentIdentity = { scheduleId: OTHER_PLAYLIST, contentKind: 'playlist', contentId: OTHER_PLAYLIST,
    nextBoundaryAt: new Date(NOW + 60_000) };
  const resolve = jest.fn(async (_orgId: string, _screenId: string, _options?: ResolveScreenContentOptions) => {
    trace.push('resolve-effective-identity'); return identity;
  });
  const transaction = jest.fn(async <T>(isolation: string, work: (value: EntityManager) => Promise<T>): Promise<T> => {
    expect(isolation).toBe('REPEATABLE READ'); trace.push('begin');
    try { const value = await work(manager); trace.push('commit'); return value; }
    catch (error: unknown) { trace.push('rollback'); throw error; }
  });
  const rawPush = jest.fn();
  Object.defineProperty(gateway, 'emitContentUpdated', { value: rawPush });
  const service = Object.create(ScreensService.prototype) as ScreensService;
  Object.defineProperties(service, { screenRepo: { value: { manager: { transaction } } }, gateway: { value: gateway },
    resolveContentIdentityForScreen: { value: resolve }, resolveActiveContentForScreen: { value: jest.fn() } });
  return { service, gateway, org, screen, playlist, events, trace, findOrg, findScreen, findPlaylist,
    invalidate, manager, resolve, transaction, rawPush, setIdentity: (value: ScreenContentIdentity) => { identity = value; } };
}

describe('Committed publication authoritative notification', () => {
  beforeEach(() => { jest.useFakeTimers({ now: NOW }); });
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it.each(['schedule', 'emergency'] as const)('resolves fresh %s identity and confirms scoped cache work before config-only events', async winner => {
    const f = fixture();
    if (winner === 'emergency') f.setIdentity({ scheduleId: null, contentKind: 'livestream', contentId: 'https://example.invalid/private-emergency', nextBoundaryAt: null });
    const gate = deferred();
    f.invalidate.mockImplementationOnce(async () => { f.trace.push('cache-start'); await gate.promise; f.trace.push('cache-confirmed'); });
    const controller = new AbortController();
    const notifying = f.service.notifyCommittedPublication(ORG, SCREEN, controller.signal); await flush();
    expect(f.resolve).toHaveBeenCalledWith(ORG, SCREEN, { metadataSnapshot: { manager: f.manager, at: new Date(NOW) } });
    expect(f.trace).toEqual(['begin', 'resolve-effective-identity', 'commit', 'org', 'screen', 'playlist', 'cache-start']);
    expect(f.events).toEqual([]);
    expect(f.findOrg).toHaveBeenCalledWith(ORG);
    expect(f.findScreen).toHaveBeenCalledWith({ where: { id: SCREEN, organizationId: ORG } });
    expect(f.findPlaylist).toHaveBeenCalledWith({ where: { id: BASE, organizationId: ORG }, select: { id: true, name: true } });
    expect(f.invalidate).toHaveBeenCalledWith(ORG, SCREEN);
    gate.resolve(); await notifying;
    expect(f.events).toEqual([
      { namespace: '/screens', room: screenRoom(SCREEN), event: 'config:updated', payload: { screenId: SCREEN } },
      { namespace: '/dashboard', room: orgStatusRoom(ORG), event: 'screen:content', payload: {
        screenId: SCREEN, currentPlaylistId: BASE, currentPlaylistName: 'Owned base binding',
      } },
    ]);
    expect(f.rawPush).not.toHaveBeenCalled();
    expect(JSON.stringify(f.events)).not.toContain('private-emergency');
  });

  it.each(['identity', 'org', 'screen', 'playlist', 'cache'] as const)('aborts after awaiting %s without a late emit', async phase => {
    const f = fixture(), gate = deferred(), controller = new AbortController();
    if (phase === 'identity') f.resolve.mockImplementationOnce(async () => { await gate.promise; return { scheduleId: null, contentKind: null, contentId: null, nextBoundaryAt: null }; });
    if (phase === 'org') f.findOrg.mockImplementationOnce(async () => { await gate.promise; return f.org; });
    if (phase === 'screen') f.findScreen.mockImplementationOnce(async () => { await gate.promise; return f.screen; });
    if (phase === 'playlist') f.findPlaylist.mockImplementationOnce(async () => { await gate.promise; return f.playlist; });
    if (phase === 'cache') f.invalidate.mockImplementationOnce(async () => { await gate.promise; });
    const outcome = f.service.notifyCommittedPublication(ORG, SCREEN, controller.signal).then(() => null, (error: unknown) => error);
    await flush(); controller.abort(); gate.resolve();
    expect(await outcome).toMatchObject({ name: 'AbortError' }); await flush();
    expect(f.events).toEqual([]); expect(f.rawPush).not.toHaveBeenCalled();
  });

  it('does no work for an already aborted request and propagates strict identity failure', async () => {
    const f = fixture(), controller = new AbortController(); controller.abort();
    await expect(f.service.notifyCommittedPublication(ORG, SCREEN, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.transaction).not.toHaveBeenCalled();
    const failure = new NotFoundException('Synthetic target absent'); f.resolve.mockRejectedValueOnce(failure);
    await expect(f.service.notifyCommittedPublication(ORG, SCREEN, new AbortController().signal)).rejects.toBe(failure);
    expect(f.findOrg).not.toHaveBeenCalled(); expect(f.events).toEqual([]);
  });

  it('refuses absent cache and rejected cache acknowledgements without emitting', async () => {
    const missing = fixture(false);
    await expect(missing.service.notifyCommittedPublication(ORG, SCREEN, new AbortController().signal)).rejects.toThrow('unavailable');
    expect(missing.events).toEqual([]); expect(missing.findOrg).not.toHaveBeenCalled();
    const f = fixture(); f.invalidate.mockRejectedValueOnce(new Error('Synthetic cache confirmation failed'));
    await expect(f.service.notifyCommittedPublication(ORG, SCREEN, new AbortController().signal)).rejects.toThrow('cache confirmation');
    expect(f.events).toEqual([]);
  });

  it('fences a gateway disposed while waiting for cache confirmation', async () => {
    const f = fixture(), gate = deferred();
    f.invalidate.mockImplementationOnce(async () => { await gate.promise; });
    const outcome = f.service.notifyCommittedPublication(ORG, SCREEN, new AbortController().signal).then(() => null, (error: unknown) => error);
    await flush(); await f.gateway.onModuleDestroy(); gate.resolve();
    expect(await outcome).toMatchObject({ message: 'Publication notification relay was disposed' });
    expect(f.events).toEqual([]);
  });

  it('refuses a foreign target and never reads a foreign playlist name through a local binding', async () => {
    const foreign = fixture();
    await expect(foreign.gateway.emitConfigUpdatedConfirmed(ORG, OTHER_SCREEN, new AbortController().signal)).rejects.toThrow('target is unavailable');
    expect(foreign.invalidate).not.toHaveBeenCalled(); expect(foreign.events).toEqual([]);
    const f = fixture(); f.screen.currentPlaylistId = OTHER_PLAYLIST;
    await f.gateway.emitConfigUpdatedConfirmed(ORG, SCREEN, new AbortController().signal);
    expect(f.findPlaylist).toHaveBeenCalledWith({ where: { id: OTHER_PLAYLIST, organizationId: ORG }, select: { id: true, name: true } });
    expect(f.events[1].payload).toMatchObject({ currentPlaylistName: null });
    expect(JSON.stringify(f.events)).not.toContain('Private foreign name');
  });

  it('defers a currently suspended workspace without invalidation or notification', async () => {
    const f = fixture(); f.org.suspendedAt = new Date(NOW);
    await expect(f.service.notifyCommittedPublication(ORG, SCREEN, new AbortController().signal)).rejects.toThrow('workspace is unavailable');
    expect(f.findScreen).not.toHaveBeenCalled(); expect(f.invalidate).not.toHaveBeenCalled(); expect(f.events).toEqual([]);
  });
});
