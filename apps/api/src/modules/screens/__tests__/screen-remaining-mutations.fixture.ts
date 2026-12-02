import type { EntityManager } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { createScreenBindingFixture } from './screen-binding.fixture';

/** Existing mutation methods with explicit synthetic interleaving/IO adapters. */
export function createRemainingScreenMutationFixture() {
  const f = createScreenBindingFixture();
  f.rows(Screen)[0].siteId = 'site-1';
  const controls = { beforeWrite: null as (() => void) | null, groupAllowed: true, kioskSite: 'site-1' };
  const interleave = () => { const work = controls.beforeWrite; controls.beforeWrite = null; work?.(); };
  f.bindControls.beforeMint = interleave;
  const createQueryBuilder = f.repository.createQueryBuilder.bind(f.repository);
  f.repository.createQueryBuilder = ((...args: Parameters<typeof createQueryBuilder>) => {
    const qb = createQueryBuilder(...args);
    const read = qb.getRawAndEntities.bind(qb);
    qb.getRawAndEntities = async () => {
      const result = await read();
      if (!f.manager.queryRunner?.isTransactionActive) interleave();
      return result;
    };
    return qb;
  }) as typeof f.repository.createQueryBuilder;
  const record = (event: string) => f.events.push(event + ':' + String(f.manager.queryRunner?.isTransactionActive));
  const query = f.manager.query.bind(f.manager);
  f.manager.query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    if (sql.includes('pg_advisory_xact_lock')) { record('org-lock'); return []; }
    if (sql.includes('screen_groups')) { record('group-check'); return controls.groupAllowed ? [{ id: params?.[0] }] : []; }
    if (sql.includes('kiosk_apps')) { record('kiosk-check'); return [{ id: params?.[0], site_id: controls.kioskSite }]; }
    return query(sql, params);
  }) as EntityManager['query'];
  Object.assign(Reflect.get(f.service, 'pairing'), { issue: async () => {
    record('issue'); return { code: 'ABC234', expiresAt: new Date('2026-11-03T00:00:00Z') };
  } });
  Object.assign(Reflect.get(f.service, 'gateway'), { kickPlayerSocket: () => record('kick') });
  Object.defineProperties(f.service, {
    hydratePlaylistName: { value: async () => record('hydrate') },
    auditLog: { value: { record: async () => record('audit-override') } },
  });
  return { ...f, mutationControls: controls };
}
