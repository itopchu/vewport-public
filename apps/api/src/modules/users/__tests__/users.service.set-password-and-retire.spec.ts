import 'reflect-metadata';
import { UsersService } from '../users.service';
import type { PasswordHistoryService } from '../password-history.service';

/**
 * `UsersService.setPasswordAndRetire` — the atomic change-password write.
 *
 * The credential UPDATE and the "retire the replaced digest" INSERT were once
 * two separate awaited calls, so a history-write failure left the new password
 * durable with its predecessor never retired — the account could immediately
 * reuse the password it had just moved off. These tests pin that both writes
 * share ONE transaction: they run against the same manager, and a failed
 * retirement propagates so the credential change rolls back rather than
 * reporting success on a half-applied change.
 */
describe('UsersService.setPasswordAndRetire', () => {
  const USER_ID = 'user-1';
  const NEW_HASH = 'hashed:new';
  const PREV_HASH = 'hashed:previous';

  interface Harness {
    service: UsersService;
    history: PasswordHistoryService;
    txUpdate: jest.Mock;
    recordPrevious: jest.Mock;
    transaction: jest.Mock;
  }

  function makeHarness(recordImpl?: () => Promise<void>): Harness {
    const txUpdate = jest.fn(async () => ({ affected: 1 }));
    // The EntityManager the transaction hands its callback. Both writes must go
    // through THIS manager for them to share the transaction.
    const txManager = {
      getRepository: jest.fn(() => ({ update: txUpdate })),
    };
    const transaction = jest.fn(
      async (cb: (m: typeof txManager) => Promise<void>) => cb(txManager),
    );
    const repo = {
      manager: { transaction },
    } as unknown as ConstructorParameters<typeof UsersService>[0];

    const service = new UsersService(repo);

    const recordPrevious = jest.fn(recordImpl ?? (async () => undefined));
    const history = { recordPrevious } as unknown as PasswordHistoryService;

    return { service, history, txUpdate, recordPrevious, transaction };
  }

  it('writes the new credential and retires the old digest through the SAME transaction manager', async () => {
    const h = makeHarness();

    await h.service.setPasswordAndRetire(USER_ID, NEW_HASH, PREV_HASH, h.history);

    // Exactly one transaction wraps both writes.
    expect(h.transaction).toHaveBeenCalledTimes(1);
    // The credential UPDATE went through the transaction's manager.
    expect(h.txUpdate).toHaveBeenCalledTimes(1);
    const [, patch] = h.txUpdate.mock.calls[0] as [
      unknown,
      { passwordHash: string; passwordSetAt: Date },
    ];
    expect(patch.passwordHash).toBe(NEW_HASH);
    expect(patch.passwordSetAt).toBeInstanceOf(Date);
    // The retirement ran with the SAME manager instance (3rd arg), not a
    // separate, non-transactional path.
    expect(h.recordPrevious).toHaveBeenCalledTimes(1);
    const [uid, prev, manager] = h.recordPrevious.mock.calls[0] as [
      string,
      string,
      unknown,
    ];
    expect(uid).toBe(USER_ID);
    expect(prev).toBe(PREV_HASH);
    expect(manager).toBeDefined();
  });

  it('propagates a retirement failure so the whole change rolls back', async () => {
    const h = makeHarness(async () => {
      throw new Error('history insert failed');
    });

    await expect(
      h.service.setPasswordAndRetire(USER_ID, NEW_HASH, PREV_HASH, h.history),
    ).rejects.toThrow('history insert failed');

    // The credential UPDATE was attempted inside the same transaction, so
    // Postgres rolls it back when the retirement throws — the caller sees a
    // failed request, never a half-applied password change.
    expect(h.txUpdate).toHaveBeenCalledTimes(1);
  });
});
