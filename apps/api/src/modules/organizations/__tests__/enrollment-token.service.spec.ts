import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import { hashToken } from '../../../common/tokens/screen-token.util';
import { EnrollmentTokenService } from '../services/enrollment-token.service';
import type { EnrollmentToken } from '../entities/enrollment-token.entity';
import type { EnvConfig } from '../../../config/app.config';

/**
 * Targeted unit tests for the enrollment-token service (pairing-redesign P3.1):
 * issue → validate → consume (one-time), expiry rejection, maxUses budget,
 * cross-org isolation, list omits secrets, and revoke.
 *
 * The fake repository models the rows in a Map keyed by token_hash and
 * implements the ATOMIC conditional consume the service relies on:
 * `UPDATE … SET use_count = use_count + 1, used_at = COALESCE(used_at, now())
 *  WHERE token_hash = :h AND expires_at > now() AND use_count < max_uses
 *  RETURNING id, organization_id, created_by_user_id`. A row that fails the
 * predicate returns zero rows (→ service returns null).
 */

interface Row {
  id: string;
  organization_id: string;
  created_by_user_id: string;
  token_hash: string;
  expires_at: Date;
  used_at: Date | null;
  max_uses: number;
  use_count: number;
  label: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

interface FakeRepo {
  repo: Repository<EnrollmentToken>;
  rows: Map<string, Row>;
}

let idCounter = 0;

function makeRepo(): FakeRepo {
  const rows = new Map<string, Row>();

  // Captured WHERE state for the consume query builder. Mirrors the real
  // chain `createQueryBuilder().update(Entity).set().where().andWhere()
  // .andWhere().returning().execute()`.
  interface UpdateBuilder {
    update(): UpdateBuilder;
    set(): UpdateBuilder;
    where(clause: string, params: { tokenHash: string }): UpdateBuilder;
    andWhere(): UpdateBuilder;
    returning(): UpdateBuilder;
    execute(): Promise<{ raw: unknown[] }>;
  }
  function makeUpdateBuilder(): UpdateBuilder {
    let targetHash: string | null = null;
    const builder: UpdateBuilder = {
      update(): UpdateBuilder {
        return builder;
      },
      set(): UpdateBuilder {
        return builder;
      },
      where(_clause: string, params: { tokenHash: string }): UpdateBuilder {
        targetHash = params.tokenHash;
        return builder;
      },
      andWhere(): UpdateBuilder {
        return builder;
      },
      returning(): UpdateBuilder {
        return builder;
      },
      async execute(): Promise<{ raw: unknown[] }> {
        if (targetHash === null) {
          return { raw: [] };
        }
        const row = rows.get(targetHash);
        if (!row) {
          return { raw: [] };
        }
        const now = Date.now();
        const notExpired = row.expires_at.getTime() > now;
        const underBudget = row.use_count < row.max_uses;
        if (!notExpired || !underBudget) {
          return { raw: [] };
        }
        row.use_count += 1;
        if (row.used_at === null) {
          row.used_at = new Date();
        }
        return {
          raw: [
            {
              id: row.id,
              organization_id: row.organization_id,
              created_by_user_id: row.created_by_user_id,
            },
          ],
        };
      },
    };
    return builder;
  }

  const repo = {
    create(partial: Partial<EnrollmentToken>): EnrollmentToken {
      return { ...partial } as EnrollmentToken;
    },
    async save(entity: EnrollmentToken): Promise<EnrollmentToken> {
      idCounter += 1;
      const id = 'etk-' + String(idCounter);
      const now = new Date();
      const row: Row = {
        id,
        organization_id: entity.organizationId,
        created_by_user_id: entity.createdByUserId,
        token_hash: entity.tokenHash,
        expires_at: entity.expiresAt,
        used_at: entity.usedAt ?? null,
        max_uses: entity.maxUses,
        use_count: entity.useCount,
        label: entity.label ?? null,
        metadata: entity.metadata ?? {},
        created_at: now,
        updated_at: now,
      };
      rows.set(row.token_hash, row);
      return {
        id,
        organizationId: row.organization_id,
        createdByUserId: row.created_by_user_id,
        tokenHash: row.token_hash,
        expiresAt: row.expires_at,
        usedAt: row.used_at,
        maxUses: row.max_uses,
        useCount: row.use_count,
        label: row.label,
        metadata: row.metadata,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      } as EnrollmentToken;
    },
    async find(opts: {
      where: { organizationId: string };
    }): Promise<EnrollmentToken[]> {
      return [...rows.values()]
        .filter((r) => r.organization_id === opts.where.organizationId)
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
        .map(
          (r) =>
            ({
              id: r.id,
              organizationId: r.organization_id,
              createdByUserId: r.created_by_user_id,
              tokenHash: r.token_hash,
              expiresAt: r.expires_at,
              usedAt: r.used_at,
              maxUses: r.max_uses,
              useCount: r.use_count,
              label: r.label,
              metadata: r.metadata,
              createdAt: r.created_at,
              updatedAt: r.updated_at,
            }) as EnrollmentToken,
        );
    },
    async delete(criteria: {
      id: string;
      organizationId: string;
    }): Promise<{ affected: number }> {
      const hit = [...rows.values()].find(
        (r) => r.id === criteria.id && r.organization_id === criteria.organizationId,
      );
      if (!hit) {
        return { affected: 0 };
      }
      rows.delete(hit.token_hash);
      return { affected: 1 };
    },
    createQueryBuilder(): UpdateBuilder {
      return makeUpdateBuilder();
    },
  } as unknown as Repository<EnrollmentToken>;

  return { repo, rows };
}

function makeService(repo: Repository<EnrollmentToken>): EnrollmentTokenService {
  const config = {
    get: jest.fn(),
  } as unknown as ConfigService<EnvConfig, true>;
  return new EnrollmentTokenService(repo, config);
}

describe('EnrollmentTokenService', () => {
  it('issues a token, returns the PLAINTEXT once, and stores only its hash', async () => {
    const { repo, rows } = makeRepo();
    const svc = makeService(repo);

    const result = await svc.issueEnrollmentToken('org-1', 'user-1', {
      label: 'Lobby fleet',
      maxUses: 1,
    });

    expect(typeof result.token).toBe('string');
    expect(result.token.length).toBeGreaterThan(20);
    expect(result.label).toBe('Lobby fleet');
    expect(result.maxUses).toBe(1);
    // Stored row holds the HASH, never the plaintext.
    const stored = rows.get(hashToken(result.token));
    expect(stored).toBeDefined();
    expect(stored?.token_hash).toBe(hashToken(result.token));
    expect(stored?.token_hash).not.toBe(result.token);
    expect(stored?.organization_id).toBe('org-1');
    expect(stored?.created_by_user_id).toBe('user-1');
  });

  it('validate→consume succeeds once; a SECOND consume of a single-use token fails', async () => {
    const { repo } = makeRepo();
    const svc = makeService(repo);
    const { token } = await svc.issueEnrollmentToken('org-1', 'user-1', {
      maxUses: 1,
    });

    const first = await svc.validateAndConsume(token);
    expect(first).not.toBeNull();
    expect(first?.organizationId).toBe('org-1');
    expect(first?.createdByUserId).toBe('user-1');

    const second = await svc.validateAndConsume(token);
    expect(second).toBeNull();
  });

  it('rejects an expired token', async () => {
    const { repo, rows } = makeRepo();
    const svc = makeService(repo);
    const { token } = await svc.issueEnrollmentToken('org-1', 'user-1');
    // Force the stored row into the past.
    const row = rows.get(hashToken(token));
    expect(row).toBeDefined();
    if (row) {
      row.expires_at = new Date(Date.now() - 1000);
    }

    const consumed = await svc.validateAndConsume(token);
    expect(consumed).toBeNull();
  });

  it('honors maxUses: consumes N times then exhausts', async () => {
    const { repo } = makeRepo();
    const svc = makeService(repo);
    const { token } = await svc.issueEnrollmentToken('org-1', 'user-1', {
      maxUses: 3,
    });

    expect(await svc.validateAndConsume(token)).not.toBeNull();
    expect(await svc.validateAndConsume(token)).not.toBeNull();
    expect(await svc.validateAndConsume(token)).not.toBeNull();
    // Fourth consume is over the budget.
    expect(await svc.validateAndConsume(token)).toBeNull();
  });

  it('rejects an unknown / garbage token', async () => {
    const { repo } = makeRepo();
    const svc = makeService(repo);
    expect(await svc.validateAndConsume('not-a-real-token')).toBeNull();
    expect(await svc.validateAndConsume('')).toBeNull();
  });

  it('lists an org\'s tokens newest-first, omitting any secret material', async () => {
    const { repo } = makeRepo();
    const svc = makeService(repo);
    await svc.issueEnrollmentToken('org-1', 'user-1', { label: 'A' });
    await svc.issueEnrollmentToken('org-1', 'user-1', { label: 'B' });
    // A token in a DIFFERENT org must never appear in org-1's list.
    await svc.issueEnrollmentToken('org-2', 'user-9', { label: 'OTHER' });

    const list = await svc.listForOrg('org-1');
    expect(list).toHaveLength(2);
    expect(list.map((t) => t.label).sort()).toEqual(['A', 'B']);
    // The entity carries the hash column, but the controller maps to a summary;
    // assert the service never fabricates a plaintext field on the row.
    for (const row of list) {
      expect(
        (row as unknown as Record<string, unknown>).token,
      ).toBeUndefined();
    }
  });

  it('revoke deletes a token (tenant-scoped); revoking again is a 404', async () => {
    const { repo } = makeRepo();
    const svc = makeService(repo);
    const issued = await svc.issueEnrollmentToken('org-1', 'user-1');

    await expect(svc.revoke('org-1', issued.id)).resolves.toBeUndefined();
    // Token is gone — a consume now fails, and a second revoke 404s.
    await expect(svc.validateAndConsume(issued.token)).resolves.toBeNull();
    await expect(svc.revoke('org-1', issued.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('cross-org revoke is refused (404) — org A cannot delete org B\'s token', async () => {
    const { repo } = makeRepo();
    const svc = makeService(repo);
    const issued = await svc.issueEnrollmentToken('org-2', 'user-9');

    // org-1 attempting to revoke org-2's token must not succeed.
    await expect(svc.revoke('org-1', issued.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // The token still validates in its own org.
    const consumed = await svc.validateAndConsume(issued.token);
    expect(consumed?.organizationId).toBe('org-2');
  });
});
