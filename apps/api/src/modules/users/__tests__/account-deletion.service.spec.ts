import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { OrgRole } from '@vewport/shared-types';
import { AccountDeletionService } from '../account-deletion.service';
import { Membership } from '../../organizations/entities/membership.entity';
import { User } from '../entities/user.entity';
import type { AuthService } from '../../auth/auth.service';
import type { PasswordHistoryService } from '../password-history.service';
import { Organization } from '../../organizations/entities/organization.entity';
import { MediaContent } from '../../media/entities/media-content.entity';
import { WidgetPlugin } from '../../media/entities/widget-plugin.entity';
import { WidgetBundleInstall } from '../../media/entities/widget-bundle-install.entity';
import { AgentMediaImport } from '../../media/entities/agent-media-import.entity';
import { MediaAsset } from '../../media/entities/media-asset.entity';

/**
 * Unit tests for {@link AccountDeletionService} — the self-service account
 * deletion orchestrator. Covers the three per-workspace outcomes (solo-owned
 * → hard delete, owner-with-members → blocked, shared non-owner → leave) plus
 * the user anonymisation + token revocation.
 */

const USER_ID = 'user-1';

interface MembershipFixture {
  id: string;
  organizationId: string;
  role: OrgRole;
  orgName: string;
  /** Active members OTHER than USER_ID in this workspace. */
  otherActiveMembers: number;
}

interface TxSpies {
  query: jest.Mock;
  membershipUpdate: jest.Mock;
  userUpdate: jest.Mock;
}

function makeService(memberships: MembershipFixture[]): {
  service: AccountDeletionService;
  tx: TxSpies;
  transaction: jest.Mock;
  revokeAllForUser: jest.Mock;
  purgeForUser: jest.Mock;
} {
  const membershipRepo = {
    find: jest.fn(async () =>
      memberships.map((m) => ({
        id: m.id,
        organizationId: m.organizationId,
        userId: USER_ID,
        role: m.role,
        isActive: true,
        organization: { id: m.organizationId, name: m.orgName },
      })),
    ),
    count: jest.fn(async (opts: { where: { organizationId: string } }) => {
      const m = memberships.find(
        (x) => x.organizationId === opts.where.organizationId,
      );
      return m ? m.otherActiveMembers : 0;
    }),
  } as unknown as Repository<Membership>;

  const tx: TxSpies = {
    query: jest.fn(async () => undefined),
    membershipUpdate: jest.fn(async () => undefined),
    userUpdate: jest.fn(async () => undefined),
  };

  const entityManager = {
    query: tx.query,
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Membership) {
        const qb = { select: () => qb, where: () => qb, orderBy: () => qb, setLock: () => qb, getMany: async () => [] };
        return { update: tx.membershipUpdate, count: membershipRepo.count, createQueryBuilder: () => qb };
      }
      if (entity === User) return { update: tx.userUpdate };
      if (entity === Organization) return { findOne: async (options: { where: { id: string } }) =>
        memberships.find((row) => row.organizationId === options.where.id) ? { id: options.where.id } : null };
      if (entity === MediaContent || entity === WidgetPlugin || entity === WidgetBundleInstall || entity === AgentMediaImport || entity === MediaAsset) {
        const qb = { select: () => qb, where: () => qb, andWhere: () => qb, orderBy: () => qb, setLock: () => qb, getMany: async () => [] };
        return { createQueryBuilder: () => qb, delete: async () => ({ affected: 0 }) };
      }
      throw new Error('unexpected repo request');
    }),
  };

  const transaction = jest.fn(
    async (cb: (em: typeof entityManager) => Promise<unknown>) => cb(entityManager),
  );
  const dataSource = { transaction } as unknown as DataSource;

  const revokeAllForUser = jest.fn(async () => undefined);
  const auth = { revokeAllForUser } as unknown as AuthService;

  // History purge runs inside the deletion transaction; spied so the
  // anonymisation test can assert a tombstoned user keeps no password digests.
  const purgeForUser = jest.fn(async () => undefined);
  const passwordHistory = {
    purgeForUser,
  } as unknown as PasswordHistoryService;

  const service = new AccountDeletionService(
    dataSource,
    membershipRepo,
    auth,
    passwordHistory,
  );
  return { service, tx, transaction, revokeAllForUser, purgeForUser };
}

describe('AccountDeletionService', () => {
  it('hard-deletes a solo-owned workspace and anonymises the user', async () => {
    const { service, tx, revokeAllForUser, purgeForUser } = makeService([
      {
        id: 'm1',
        organizationId: 'org-solo',
        role: OrgRole.OWNER,
        orgName: 'My Workspace',
        otherActiveMembers: 0,
      },
    ]);

    const result = await service.deleteAccount(USER_ID);

    expect(result).toEqual({ deletedOrganizations: 1, leftOrganizations: 0 });

    // Both the attribution cleanup and the cascading org delete ran for the org.
    const deleteOrgCall = tx.query.mock.calls.find(([sql]: [string]) =>
      sql.includes('FROM "organizations"'),
    );
    expect(deleteOrgCall?.[1]).toEqual(['org-solo']);
    expect(
      tx.query.mock.calls.some(([sql]: [string]) =>
        sql.includes('FROM "signup_attributions"'),
      ),
    ).toBe(true);

    // User row anonymised with a tombstone + freed email.
    expect(tx.userUpdate).toHaveBeenCalledTimes(1);
    const [, patch] = tx.userUpdate.mock.calls[0];
    expect(patch.deletedAt).toBeInstanceOf(Date);
    expect(patch.email).toBe('deleted+' + USER_ID + '@deleted.vewport.invalid');
    expect(patch.totpEnabled).toBe(false);

    // Password history is purged INSIDE the deletion transaction. The FK
    // cascade never fires here (the row is tombstoned, not deleted), so
    // without this the "deleted" account would keep bcrypt digests of every
    // recent password its former owner used.
    expect(purgeForUser).toHaveBeenCalledWith(USER_ID, expect.anything());

    // No shared-workspace leave; all sessions revoked.
    expect(tx.membershipUpdate).not.toHaveBeenCalled();
    expect(revokeAllForUser).toHaveBeenCalledWith(USER_ID, 'account-deletion');
  });

  it('blocks deletion when an owned workspace still has other members', async () => {
    const { service, tx, transaction, revokeAllForUser } = makeService([
      {
        id: 'm1',
        organizationId: 'org-team',
        role: OrgRole.OWNER,
        orgName: 'Team Co',
        otherActiveMembers: 3,
      },
    ]);

    await expect(service.deleteAccount(USER_ID)).rejects.toMatchObject({
      response: { code: 'OWNER_HAS_MEMBERS' },
    });
    await expect(service.deleteAccount(USER_ID)).rejects.toBeInstanceOf(
      ConflictException,
    );

    // Nothing was mutated — the block happens before the transaction.
    expect(transaction).not.toHaveBeenCalled();
    expect(tx.userUpdate).not.toHaveBeenCalled();
    expect(revokeAllForUser).not.toHaveBeenCalled();
  });

  it('leaves a shared workspace where the user is not the owner', async () => {
    const { service, tx } = makeService([
      {
        id: 'm-shared',
        organizationId: 'org-shared',
        role: OrgRole.EDITOR,
        orgName: 'Shared Co',
        otherActiveMembers: 2,
      },
    ]);

    const result = await service.deleteAccount(USER_ID);

    expect(result).toEqual({ deletedOrganizations: 0, leftOrganizations: 1 });
    expect(tx.membershipUpdate).toHaveBeenCalledTimes(1);
    const [whereArg, patchArg] = tx.membershipUpdate.mock.calls[0];
    // `id` is a TypeORM In(...) FindOperator wrapping the membership ids.
    expect(whereArg.id._value).toContain('m-shared');
    expect(patchArg).toEqual({ isActive: false });
    // No workspace was deleted.
    expect(
      tx.query.mock.calls.some(([sql]: [string]) =>
        sql.includes('FROM "organizations"'),
      ),
    ).toBe(false);
    expect(tx.userUpdate).toHaveBeenCalledTimes(1);
  });

  it('mixes a solo-owned delete with a shared leave', async () => {
    const { service, tx } = makeService([
      {
        id: 'm-solo',
        organizationId: 'org-solo',
        role: OrgRole.OWNER,
        orgName: 'Mine',
        otherActiveMembers: 0,
      },
      {
        id: 'm-shared',
        organizationId: 'org-shared',
        role: OrgRole.VIEWER,
        orgName: 'Theirs',
        otherActiveMembers: 5,
      },
    ]);

    const result = await service.deleteAccount(USER_ID);

    expect(result).toEqual({ deletedOrganizations: 1, leftOrganizations: 1 });
    expect(
      tx.query.mock.calls.some(
        ([sql, params]: [string, string[]]) =>
          sql.includes('FROM "organizations"') && params[0] === 'org-solo',
      ),
    ).toBe(true);
    expect(tx.membershipUpdate).toHaveBeenCalledTimes(1);
    const [whereArg, patchArg] = tx.membershipUpdate.mock.calls[0];
    expect(whereArg.id._value).toContain('m-shared');
    expect(patchArg).toEqual({ isActive: false });
  });
});
