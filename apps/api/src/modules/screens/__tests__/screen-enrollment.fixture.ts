import type { DeepPartial, EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import { createLegacyScreenPairingFixture } from '../../player-api/__tests__/legacy-screen-pairing.fixture';
import { SitesService } from '../../sites/sites.service';
import { SiteEntity } from '../../sites/entities/site.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { Screen } from '../entities/screen.entity';

/** Real screen/site creation; synthetic DB/savepoint, quota, pairing/config adapters. */
export function createScreenEnrollmentFixture() {
  const f = createLegacyScreenPairingFixture();
  f.rows(Screen).splice(0);
  f.rows(Membership)[0].role = OrgRole.ADMIN;
  const create = f.repository.create.bind(f.repository);
  f.repository.create = ((input: DeepPartial<Screen>) => create({
    createdByUserId: null, currentPlaylistId: null, enabled: true, isSample: false, ...input,
  })) as Repository<Screen>['create'];
  const transaction = f.manager.transaction.bind(f.manager);
  f.manager.transaction = (async <T>(work: (manager: EntityManager) => Promise<T>): Promise<T> => {
    if (!f.manager.queryRunner?.isTransactionActive) return transaction(work);
    // Only Screen.save runs in the creation SAVEPOINT. Model its rollback;
    // PostgreSQL savepoint/aborted-transaction semantics remain unverified.
    const snapshot = structuredClone(f.rows(Screen)); f.events.push('savepoint');
    try { return await work(f.manager); }
    catch (error: unknown) { f.rows(Screen).splice(0, f.rows(Screen).length, ...snapshot); throw error; }
  }) as EntityManager['transaction'];
  const getRepository = f.manager.getRepository.bind(f.manager);
  f.manager.getRepository = <T extends ObjectLiteral>(target: EntityTarget<T>): Repository<T> => {
    const repository = getRepository<T>(target);
    if (target === SiteEntity) repository.exists = async options => (await repository.find({ ...options, take: 1 })).length > 0;
    return repository;
  };
  Object.defineProperty(f.service, 'sites', { value: new SitesService(f.manager.getRepository(SiteEntity), f.repository) });
  Object.assign(Reflect.get(f.service, 'pairing'), { issue: async () => {
    f.events.push('issue-code:' + String(f.manager.queryRunner?.isTransactionActive));
    return { code: 'ABC234', expiresAt: new Date('2026-11-03T00:00:00Z') };
  } });
  return f;
}
