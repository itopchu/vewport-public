import 'reflect-metadata';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import {
  PASSWORD_HISTORY_LIMIT,
  PASSWORD_REUSED_CODE,
  PasswordHistoryService,
} from '../password-history.service';
import type { PasswordHistory } from '../entities/password-history.entity';

/**
 * Unit tests for {@link PasswordHistoryService} — the single choke point every
 * password-set path runs through.
 *
 * Hashes are generated at cost 4 (not the production 12) purely so the suite
 * runs in seconds; the service never hard-codes a cost, it only ever calls
 * `bcrypt.compare`, which reads the cost out of the stored digest. That is
 * exactly why comparison must be `bcrypt.compare` and never string equality —
 * two digests of the same password differ under per-hash salts.
 */

const USER_ID = 'user-1';
const TEST_ROUNDS = 4;

interface Row {
  id: string;
  userId: string;
  passwordHash: string;
  createdAt: Date;
}

/**
 * In-memory stand-in for the repository, honouring the ordering and `take`
 * the service relies on, so prune/retention behaviour is genuinely exercised
 * rather than asserted against a mock's call log.
 */
function makeRepo(seed: Row[] = []): {
  repo: Repository<PasswordHistory>;
  rows: Row[];
  failFind: (on: boolean) => void;
} {
  const rows: Row[] = [...seed];
  let shouldFail = false;
  let counter = seed.length;

  const sorted = (): Row[] =>
    [...rows].sort((a, b) => {
      const delta = b.createdAt.getTime() - a.createdAt.getTime();
      return delta !== 0 ? delta : b.id.localeCompare(a.id);
    });

  const repo = {
    find: jest.fn(async (opts?: { take?: number }) => {
      if (shouldFail) throw new Error('connection terminated');
      const ordered = sorted();
      return opts?.take ? ordered.slice(0, opts.take) : ordered;
    }),
    create: jest.fn((input: { userId: string; passwordHash: string }) => ({
      ...input,
    })),
    save: jest.fn(async (input: { userId: string; passwordHash: string }) => {
      counter += 1;
      const row: Row = {
        id: `h-${counter}`,
        userId: input.userId,
        passwordHash: input.passwordHash,
        // Monotonic so ordering is deterministic without real clock skew.
        createdAt: new Date(1_700_000_000_000 + counter * 1000),
      };
      rows.push(row);
      return row;
    }),
    delete: jest.fn(async (criteria: { id?: { _value: string[] } ; userId?: string }) => {
      const before = rows.length;
      if (criteria.userId) {
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (rows[i].userId === criteria.userId) rows.splice(i, 1);
        }
      } else if (criteria.id) {
        const ids: string[] = criteria.id._value;
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (ids.includes(rows[i].id)) rows.splice(i, 1);
        }
      }
      return { affected: before - rows.length };
    }),
  } as unknown as Repository<PasswordHistory>;

  return { repo, rows, failFind: (on: boolean) => { shouldFail = on; } };
}

async function hash(password: string): Promise<string> {
  return bcrypt.hash(password, TEST_ROUNDS);
}

describe('PasswordHistoryService.assertNotReused', () => {
  it('rejects the CURRENT password', async () => {
    const { repo } = makeRepo();
    const svc = new PasswordHistoryService(repo);
    const currentHash = await hash('CurrentPassw0rd!');

    await expect(
      svc.assertNotReused(USER_ID, 'CurrentPassw0rd!', currentHash),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a RETAINED old password', async () => {
    const oldHash = await hash('OldPassw0rd!');
    const { repo } = makeRepo([
      {
        id: 'h-1',
        userId: USER_ID,
        passwordHash: oldHash,
        createdAt: new Date(1_700_000_001_000),
      },
    ]);
    const svc = new PasswordHistoryService(repo);
    const currentHash = await hash('SomethingElse123!');

    await expect(
      svc.assertNotReused(USER_ID, 'OldPassw0rd!', currentHash),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts an unrelated new password', async () => {
    const oldHash = await hash('OldPassw0rd!');
    const { repo } = makeRepo([
      {
        id: 'h-1',
        userId: USER_ID,
        passwordHash: oldHash,
        createdAt: new Date(1_700_000_001_000),
      },
    ]);
    const svc = new PasswordHistoryService(repo);
    const currentHash = await hash('CurrentPassw0rd!');

    await expect(
      svc.assertNotReused(USER_ID, 'BrandNewPassw0rd!', currentHash),
    ).resolves.toBeUndefined();
  });

  it('carries the stable PASSWORD_REUSED code and leaks nothing about WHICH digest matched', async () => {
    const { repo } = makeRepo([
      {
        id: 'h-1',
        userId: USER_ID,
        passwordHash: await hash('OldPassw0rd!'),
        createdAt: new Date(1_700_000_001_000),
      },
    ]);
    const svc = new PasswordHistoryService(repo);
    const currentHash = await hash('CurrentPassw0rd!');

    /** Runs the check and returns the rejection it is expected to produce. */
    const rejectionFor = async (candidate: string): Promise<BadRequestException> => {
      try {
        await svc.assertNotReused(USER_ID, candidate, currentHash);
      } catch (error: unknown) {
        return error as BadRequestException;
      }
      throw new Error(`expected ${candidate} to be rejected as reused`);
    };

    const fromCurrent = await rejectionFor('CurrentPassw0rd!');
    const fromHistory = await rejectionFor('OldPassw0rd!');

    const bodyOf = (e: BadRequestException): { code: string; message: string } =>
      e.getResponse() as { code: string; message: string };

    expect(bodyOf(fromCurrent).code).toBe(PASSWORD_REUSED_CODE);
    // Identical rejection either way — a distinguishable message would tell an
    // attacker with a stolen reset token how the victim rotates passwords.
    expect(bodyOf(fromHistory).message).toBe(bodyOf(fromCurrent).message);
  });

  it('FAILS CLOSED when the history cannot be read', async () => {
    const { repo, failFind } = makeRepo();
    const svc = new PasswordHistoryService(repo);
    const currentHash = await hash('CurrentPassw0rd!');
    failFind(true);

    // A DB outage must not silently downgrade to "no history, allow anything".
    await expect(
      svc.assertNotReused(USER_ID, 'BrandNewPassw0rd!', currentHash),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('treats an unusable stored digest as a non-match instead of locking the user out', async () => {
    // The anonymisation sentinel is not a bcrypt digest; one corrupt row must
    // not permanently block a password change.
    const { repo } = makeRepo([
      {
        id: 'h-1',
        userId: USER_ID,
        passwordHash: 'deleted:not-a-bcrypt-digest',
        createdAt: new Date(1_700_000_001_000),
      },
    ]);
    const svc = new PasswordHistoryService(repo);

    await expect(
      svc.assertNotReused(USER_ID, 'BrandNewPassw0rd!', await hash('Current1!')),
    ).resolves.toBeUndefined();
  });

  it('never stores or echoes the plaintext it was given', async () => {
    const { repo, rows } = makeRepo();
    const svc = new PasswordHistoryService(repo);

    await svc.assertNotReused(USER_ID, 'PlaintextNeverStored1!', null);
    await svc.recordPrevious(USER_ID, await hash('PlaintextNeverStored1!'));

    expect(rows).toHaveLength(1);
    expect(rows[0].passwordHash).not.toContain('PlaintextNeverStored1!');
    expect(rows[0].passwordHash.startsWith('$2')).toBe(true);
  });
});

describe('PasswordHistoryService.recordPrevious', () => {
  it(`prunes to the newest ${PASSWORD_HISTORY_LIMIT} entries`, async () => {
    const { repo, rows } = makeRepo();
    const svc = new PasswordHistoryService(repo);

    // Retire more digests than the retention window allows.
    const total = PASSWORD_HISTORY_LIMIT + 3;
    for (let i = 0; i < total; i += 1) {
      await svc.recordPrevious(USER_ID, await hash(`Passw0rd-${i}!`));
    }

    expect(rows).toHaveLength(PASSWORD_HISTORY_LIMIT);

    // The survivors are the NEWEST ones: the most recent digest still matches,
    // the oldest has aged out and would now be accepted again.
    const svc2 = new PasswordHistoryService(repo);
    await expect(
      svc2.assertNotReused(USER_ID, `Passw0rd-${total - 1}!`, null),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc2.assertNotReused(USER_ID, 'Passw0rd-0!', null),
    ).resolves.toBeUndefined();
  });

  it('does not throw when the bookkeeping write fails OUTSIDE a transaction', async () => {
    const { repo } = makeRepo();
    (repo.save as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const svc = new PasswordHistoryService(repo);

    // The credential write already committed on its own. Surfacing this would
    // tell the user their change failed when it succeeded.
    await expect(
      svc.recordPrevious(USER_ID, await hash('Passw0rd!')),
    ).resolves.toBeUndefined();
  });

  it('N8: RE-THROWS when the write fails INSIDE a caller transaction', async () => {
    const { repo } = makeRepo();
    const txRepo = { ...repo, save: jest.fn().mockRejectedValue(new Error('deadlock')) };
    const manager = {
      getRepository: jest.fn(() => txRepo),
    } as unknown as EntityManager;
    const svc = new PasswordHistoryService(repo);

    // Postgres aborts the whole transaction on the first failed statement:
    // every later statement errors and COMMIT silently becomes ROLLBACK.
    // Swallowing here did not "keep the password change that succeeded" — it
    // discarded the password write and reported success anyway. Propagating is
    // what makes the response match what actually landed.
    await expect(
      svc.recordPrevious(USER_ID, await hash('Passw0rd!'), manager),
    ).rejects.toThrow('deadlock');
  });

  it('N8: a transactional caller sees the failure, so its password write rolls back', async () => {
    const { repo } = makeRepo();
    const txRepo = { ...repo, save: jest.fn().mockRejectedValue(new Error('deadlock')) };
    const manager = {
      getRepository: jest.fn(() => txRepo),
    } as unknown as EntityManager;
    const svc = new PasswordHistoryService(repo);

    // Stand-in for `dataSource.transaction`: the callback's rejection is what
    // drives the ROLLBACK, so the caller must be allowed to see it.
    let committed = false;
    const runTransaction = async (): Promise<void> => {
      await svc.recordPrevious(USER_ID, await hash('Passw0rd!'), manager);
      committed = true;
    };

    await expect(runTransaction()).rejects.toThrow('deadlock');
    expect(committed).toBe(false);
  });
});

describe('PasswordHistoryService.purgeForUser', () => {
  it('drops every retained digest for the user (account anonymisation)', async () => {
    const { repo, rows } = makeRepo([
      {
        id: 'h-1',
        userId: USER_ID,
        passwordHash: await hash('One1!'),
        createdAt: new Date(1_700_000_001_000),
      },
      {
        id: 'h-2',
        userId: USER_ID,
        passwordHash: await hash('Two2!'),
        createdAt: new Date(1_700_000_002_000),
      },
      {
        id: 'h-3',
        userId: 'other-user',
        passwordHash: await hash('Three3!'),
        createdAt: new Date(1_700_000_003_000),
      },
    ]);
    const svc = new PasswordHistoryService(repo);

    await svc.purgeForUser(USER_ID);

    // Scoped to the one user — another account's history is untouched.
    expect(rows.map((r) => r.userId)).toEqual(['other-user']);
  });
});
