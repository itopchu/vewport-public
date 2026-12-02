import 'reflect-metadata';

/**
 * N13 — the CPU cost of `POST /users/me/change-password`.
 *
 * bcrypt at cost 12 is ~60ms of CPU per operation by design, and this route
 * lets an authenticated caller decide when to spend them. Adding password
 * history took the route from 2 operations to 8 — a 4x amplification behind a
 * single request — so the count is a property worth pinning, not an incidental
 * detail. A future edit that reinstates the redundant current-password
 * comparison, or that quietly raises the retained-history count, turns this
 * red.
 *
 * `bcryptjs` is mocked wholesale because its exports are non-configurable and
 * cannot be spied on in place. The mock counts calls; the real algorithm is
 * irrelevant to what is being measured here.
 */

jest.mock('bcryptjs', () => ({
  hash: jest.fn(async (value: string) => `hashed:${value}`),
  compare: jest.fn(async (plain: string, digest: string) => digest === `hashed:${plain}`),
}));

import * as bcrypt from 'bcryptjs';
import { UsersController } from '../users.controller';
import {
  PASSWORD_HISTORY_LIMIT,
  PasswordHistoryService,
} from '../password-history.service';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import type { ChangePasswordDto } from '../dto/change-password.dto';
import type { PasswordHistory } from '../entities/password-history.entity';
import type { Repository } from 'typeorm';

const CURRENT = 'CurrentPassw0rd!';
const CURRENT_USER: AuthenticatedUser = {
  id: 'user-1',
  email: 'user@example.com',
} as AuthenticatedUser;

/**
 * Wires the REAL {@link PasswordHistoryService} behind the controller, backed
 * by an in-memory repository holding a full history. Mocking the service would
 * hide the comparisons it makes, and those are most of the cost being measured
 * — a mocked service reports the same count whether or not the redundant
 * current-password comparison was removed.
 */
function makeControllerWithRealHistory(): { controller: UsersController } {
  const rows: PasswordHistory[] = Array.from(
    { length: PASSWORD_HISTORY_LIMIT },
    (_unused, index) =>
      ({
        id: `h-${index}`,
        userId: 'user-1',
        passwordHash: `hashed:OldPassw0rd-${index}!`,
        createdAt: new Date(1_700_000_000_000 + index),
      }) as PasswordHistory,
  );
  const repo = {
    find: jest.fn(async () => rows.slice(0, PASSWORD_HISTORY_LIMIT)),
    create: jest.fn((input: Partial<PasswordHistory>) => input as PasswordHistory),
    save: jest.fn(async (entity: PasswordHistory) => entity),
    delete: jest.fn(async () => ({ affected: 0 })),
  } as unknown as Repository<PasswordHistory>;

  const users = {
    findById: jest.fn(async () => ({
      id: 'user-1',
      email: 'user@example.com',
      firstName: 'A',
      lastName: 'B',
      avatarUrl: null,
      emailVerified: true,
      systemRole: 'user',
      totpEnabled: false,
      mustSetPassword: false,
      passwordHash: `hashed:${CURRENT}`,
    })),
    setPassword: jest.fn(async () => undefined),
    // Retirement now happens inside this atomic method; it does no bcrypt work,
    // so the measured compare/hash count is unchanged. No-op here — the reuse
    // COMPARES (which are the cost) happen in assertNotReused before this runs.
    setPasswordAndRetire: jest.fn(async () => undefined),
    setInitialPassword: jest.fn(async () => undefined),
  };

  const controller = new UsersController(
    users as never,
    {} as never, // accountDeletion
    new PasswordHistoryService(repo),
    { revokeAllForUser: jest.fn(async () => undefined) } as never,
    {} as never, // mail
    { get: jest.fn(() => 'https://app.example.com') } as never,
  );
  return { controller };
}

function makeController(): {
  controller: UsersController;
  assertNotReused: jest.Mock;
} {
  const users = {
    findById: jest.fn(async () => ({
      id: 'user-1',
      email: 'user@example.com',
      firstName: 'A',
      lastName: 'B',
      avatarUrl: null,
      emailVerified: true,
      systemRole: 'user',
      totpEnabled: false,
      mustSetPassword: false,
      passwordHash: `hashed:${CURRENT}`,
    })),
    setPassword: jest.fn(async () => undefined),
    setPasswordAndRetire: jest.fn(async () => undefined),
    setInitialPassword: jest.fn(async () => undefined),
  };
  const assertNotReused = jest.fn(async () => undefined);

  const controller = new UsersController(
    users as never,
    {} as never, // accountDeletion
    { assertNotReused, recordPrevious: jest.fn(async () => undefined) } as never,
    { revokeAllForUser: jest.fn(async () => undefined) } as never,
    {} as never, // mail
    { get: jest.fn(() => 'https://app.example.com') } as never,
  );
  return { controller, assertNotReused };
}

describe('UsersController.changePassword — bcrypt cost', () => {
  beforeEach(() => {
    (bcrypt.compare as jest.Mock).mockClear();
    (bcrypt.hash as jest.Mock).mockClear();
  });

  it('N13: the whole route costs verify(1) + history(N) + hash(1), end to end', async () => {
    const { controller } = makeControllerWithRealHistory();

    await controller.changePassword(CURRENT_USER, {
      currentPassword: CURRENT,
      newPassword: 'BrandNewPassw0rd!',
    } as ChangePasswordDto);

    // Real service, real comparison count. Before the fix this was
    // 1 + 1 + 5 = 7 comparisons (plus the hash): an extra new-vs-current
    // compare on every request, against a longer retained history.
    expect(bcrypt.compare).toHaveBeenCalledTimes(1 + PASSWORD_HISTORY_LIMIT);
    // The FIRST comparison is the authentication of the current password...
    expect((bcrypt.compare as jest.Mock).mock.calls[0]).toEqual([
      CURRENT,
      `hashed:${CURRENT}`,
    ]);
    // ...and no comparison after it re-tests the new password against the
    // current digest — that question was settled by comparing plaintexts.
    const laterCalls = (bcrypt.compare as jest.Mock).mock.calls.slice(1);
    expect(
      laterCalls.some((call: unknown[]) => call[1] === `hashed:${CURRENT}`),
    ).toBe(false);
    // One hash, for the password being stored.
    expect(bcrypt.hash).toHaveBeenCalledTimes(1);
  });

  it('N13: delegates the history check with a null current-hash so it is not re-compared', async () => {
    const { controller, assertNotReused } = makeController();

    await controller.changePassword(CURRENT_USER, {
      currentPassword: CURRENT,
      newPassword: 'BrandNewPassw0rd!',
    } as ChangePasswordDto);

    expect(assertNotReused).toHaveBeenCalledWith(
      'user-1',
      'BrandNewPassw0rd!',
      null,
    );
  });

  it('N13: rejects new-equals-current with zero extra bcrypt work', async () => {
    const { controller, assertNotReused } = makeController();

    await expect(
      controller.changePassword(CURRENT_USER, {
        currentPassword: CURRENT,
        newPassword: CURRENT,
      } as ChangePasswordDto),
    ).rejects.toThrow();

    // Only the authentication compare ran; no hash, no history round trip.
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(assertNotReused).not.toHaveBeenCalled();
  });

  it('N13: the worst-case operation count stays within the documented budget', async () => {
    // verify(1) + history(PASSWORD_HISTORY_LIMIT) + hash(1). The controller
    // owns the first and last; the middle is the history service's ceiling.
    // Was 8 before this fix (an extra current-vs-new compare and a limit of 5).
    const worstCase = 1 + PASSWORD_HISTORY_LIMIT + 1;
    expect(worstCase).toBeLessThanOrEqual(5);
  });
});
