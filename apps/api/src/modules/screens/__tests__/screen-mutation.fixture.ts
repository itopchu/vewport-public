import { Logger, NotFoundException } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { createStorageFixture } from '../../media/__tests__/widget-storage.fixture';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

/** Actual screen methods with serialized synthetic storage, interleaving and commit faults. */
export function createScreenMutationFixture() {
  const f = createStorageFixture();
  const controls = { interleave: true, nextOwner: 'owner-1' as string | null, failCommit: false, transactions: 0 };
  f.rows(Screen).push(Object.assign(new Screen(), {
    id: 'screen-1', organizationId: 'org-1', createdByUserId: 'owner-1', name: 'Lobby', slug: 'lobby',
    enabled: true, forceFullscreen: false, disconnectPinHash: null, currentPlaylistId: 'old-playlist',
    currentGroupId: null, metadata: { old: true }, tokenHash: 'old-token', lastSeenAt: new Date(0),
  }));
  f.rows(Playlist).push(Object.assign(new Playlist(), { id: 'target-playlist', organizationId: 'org-1', createdByUserId: 'owner-1', name: 'Target' }));
  const concurrentEdit = () => {
    if (!controls.interleave) return;
    controls.interleave = false;
    Object.assign(f.rows(Screen)[0], { createdByUserId: controls.nextOwner, currentPlaylistId: 'newer-playlist',
      currentGroupId: 'newer-group', enabled: false, forceFullscreen: true, tokenHash: 'newer-token', lastSeenAt: new Date(1234) });
    f.events.push('concurrent-edit');
  };
  const repository = f.repo(Screen);
  Object.defineProperty(repository, 'manager', { value: f.manager });
  const reads: Array<{ params: Record<string, unknown>; lock: unknown }> = [];
  repository.createQueryBuilder = (() => {
    const params: Record<string, unknown> = {};
    let lock: unknown = null;
    const query = {
      leftJoin: () => query, addSelect: () => query,
      where: (_sql: string, values?: Record<string, unknown>) => { Object.assign(params, values); return query; },
      andWhere: (_sql: string, values?: Record<string, unknown>) => { Object.assign(params, values); return query; },
      setLock: (mode: string, _version?: number, tables?: string[]) => { lock = { mode, tables }; return query; },
      getRawAndEntities: async () => {
        reads.push({ params: { ...params }, lock });
        const rows = f.rows(Screen).filter(row => row.id === params.id && row.organizationId === params.orgId
          && (params.ownerId === undefined || row.createdByUserId === params.ownerId || row.createdByUserId === null));
        const result = { entities: structuredClone(rows), raw: rows.map(() => ({ s_currentPlaylistName: null })) };
        // Baseline has a preflight read and no write transaction. Simulate the
        // other committed edit after that read; the repaired transaction reads it.
        if (!f.manager.queryRunner?.isTransactionActive) concurrentEdit();
        return result;
      },
    };
    return query;
  }) as unknown as Repository<Screen>['createQueryBuilder'];
  const getRepository = f.manager.getRepository.bind(f.manager);
  f.manager.getRepository = ((target: Parameters<EntityManager['getRepository']>[0]) => target === Screen
    ? repository : getRepository(target)) as EntityManager['getRepository'];
  const transaction = f.db.transaction.bind(f.db);
  f.manager.transaction = (async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
    controls.transactions++;
    concurrentEdit();
    return transaction(async manager => {
      const result = await work(manager);
      if (controls.failCommit) throw new Error('synthetic-private-row-payload');
      return result;
    });
  }) as EntityManager['transaction'];
  const record = (event: string) => { f.events.push(event + ':' + String(f.manager.queryRunner?.isTransactionActive)); };
  const playlists = {
    findOne: async (orgId: string, id: string, scope?: { userId: string; isSuperAdmin: boolean }, manager?: EntityManager) => {
      const row = await (manager ?? f.manager).getRepository(Playlist).findOne({ where: {
        id, organizationId: orgId, ...(scope && !scope.isSuperAdmin ? { createdByUserId: scope.userId } : {}),
      } });
      if (!row) throw new NotFoundException('Playlist not found');
      return row;
    },
    resolveForPlayer: async (id: string) => { record('resolve-playlist'); return { id, name: 'Target', items: [] }; },
  };
  const service = Object.create(ScreensService.prototype) as ScreensService;
  Object.defineProperties(service, {
    screenRepo: { value: repository }, playlistsLookup: { value: playlists }, logger: { value: new Logger('FixtureScreens') },
    refreshPlaylistConsumer: { value: async () => record('notify-content') },
    resolveActiveContentForScreen: { value: async () => { record('resolve-content'); return { payload: null }; } },
    gateway: { value: { emitConfigUpdated: () => record('notify-config') } },
    configEtagCache: { value: { invalidateScreen: async () => record('invalidate') } },
  });
  return { ...f, service, repository, reads, controls, concurrentEdit };
}
