import type { Request } from 'express';
import type { EntityManager, EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { OrgRole, SystemRole } from '@vewport/shared-types';
import { createScreenBindingFixture } from '../../screens/__tests__/screen-binding.fixture';
import { Screen } from '../../screens/entities/screen.entity';
import { Organization } from '../../organizations/entities/organization.entity';
import { Membership } from '../../organizations/entities/membership.entity';
import { User } from '../../users/entities/user.entity';
import { PlayerApiController } from '../player-api.controller';

/** Actual controller + ScreensService, synthetic serialized repositories/pairing/config. */
export function createLegacyScreenPairingFixture(options: { screen?: Screen; issuerId?: string; quota?: Record<string, unknown> } = {}) {
  const f = createScreenBindingFixture();
  const query = f.manager.query.bind(f.manager);
  f.manager.query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    if (sql.includes('pg_advisory_xact_lock')) {
      f.events.push('org-lock:' + String(f.manager.queryRunner?.isTransactionActive));
      return [];
    }
    return query(sql, params);
  }) as EntityManager['query'];
  if (options.screen) f.rows(Screen).splice(0, 1, options.screen);
  const issuerId = options.issuerId ?? 'owner-1';
  f.rows(User).push(Object.assign(new User(), { id: issuerId, systemRole: SystemRole.USER, deletedAt: null, disabledAt: null }));
  f.rows(Membership).push(Object.assign(new Membership(), { id: 'member-1', userId: issuerId, organizationId: 'org-1', role: OrgRole.EDITOR, isActive: true }));
  const authorityReads: Array<{ entity: string; lock: unknown }> = [];
  const getRepository = f.manager.getRepository.bind(f.manager);
  f.manager.getRepository = <T extends ObjectLiteral>(target: EntityTarget<T>): Repository<T> => {
    const repository = getRepository<T>(target);
    if (target === Organization || target === Membership || target === User) {
      const find = repository.findOne.bind(repository);
      repository.findOne = async input => {
        authorityReads.push({ entity: typeof target === 'function' ? target.name : String(target), lock: input.lock });
        return find(input);
      };
    }
    return repository;
  };
  const pairing = Reflect.get(f.service, 'pairing') as Record<string, unknown>;
  Object.assign(pairing, { consume: async () => ({ screenId: f.rows(Screen)[0].id, organizationId: 'org-1', issuedByUserId: issuerId }) });
  const quota = Reflect.get(f.service, 'screenQuota') as Record<string, unknown>;
  if (options.quota) Object.assign(quota, options.quota);
  const controller = new PlayerApiController(pairing as never, f.repository, f.repo(Organization), f.service,
    Reflect.get(f.service, 'playerConfigBuilder') as never, {} as never, {} as never, {} as never,
    {} as never, quota as never, {} as never, {} as never, {} as never);
  const request = { headers: { 'user-agent': 'synthetic-private-agent' }, ip: '203.0.113.99' } as unknown as Request;
  return { ...f, controller, request, quota, authorityReads };
}
