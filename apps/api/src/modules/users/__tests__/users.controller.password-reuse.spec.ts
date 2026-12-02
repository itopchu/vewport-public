import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { UsersController } from '../users.controller';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import type { ChangePasswordDto } from '../dto/change-password.dto';
import type { SetPasswordDto } from '../dto/set-password.dto';

/**
 * Password-reuse enforcement on the two UsersController password-set paths:
 * `POST /users/me/change-password` and `POST /users/me/set-password` (the
 * first local password for a federated account).
 */

const CURRENT = 'CurrentPassw0rd!';
const CURRENT_USER: AuthenticatedUser = {
  id: 'user-1',
  email: 'user@example.com',
} as AuthenticatedUser;

interface Harness {
  controller: UsersController;
  assertNotReused: jest.Mock;
  recordPrevious: jest.Mock;
  setPassword: jest.Mock;
  setPasswordAndRetire: jest.Mock;
  setInitialPassword: jest.Mock;
  currentHash: string;
}

async function makeHarness(
  opts: { mustSetPassword?: boolean; reuseDetected?: boolean } = {},
): Promise<Harness> {
  const currentHash = await bcrypt.hash(CURRENT, 4);

  const setPassword = jest.fn(async () => undefined);
  const setPasswordAndRetire = jest.fn(async () => undefined);
  const setInitialPassword = jest.fn(async () => undefined);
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
      mustSetPassword: opts.mustSetPassword ?? false,
      passwordHash: currentHash,
    })),
    setPassword,
    setPasswordAndRetire,
    setInitialPassword,
  };

  const assertNotReused = jest.fn(async () => {
    if (opts.reuseDetected) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'PASSWORD_REUSED',
        message: 'reused',
      });
    }
  });
  const recordPrevious = jest.fn(async () => undefined);

  const controller = new UsersController(
    users as never, // users
    {} as never, // accountDeletion
    { assertNotReused, recordPrevious } as never, // passwordHistory
    { revokeAllForUser: jest.fn(async () => undefined) } as never, // auth
    {} as never, // mail
    { get: jest.fn(() => 'https://app.example.com') } as never, // config
  );

  return {
    controller,
    assertNotReused,
    recordPrevious,
    setPassword,
    setPasswordAndRetire,
    setInitialPassword,
    currentHash,
  };
}

describe('UsersController.changePassword — password reuse', () => {
  const dto = {
    currentPassword: CURRENT,
    newPassword: 'BrandNewPassw0rd!',
  } as ChangePasswordDto;

  it('checks the new password against history, then retires the old digest atomically', async () => {
    const h = await makeHarness();

    await h.controller.changePassword(CURRENT_USER, dto);

    // N13: the current-password arm is deliberately NOT delegated here — the
    // controller already proved `currentPassword` is the live password, and it
    // holds both plaintexts, so "is the new password the current one?" is
    // settled by a string compare instead of a second ~60ms bcrypt hash.
    // Passing null is what skips that comparison.
    expect(h.assertNotReused).toHaveBeenCalledWith(
      'user-1',
      'BrandNewPassw0rd!',
      null,
    );
    // The credential write and the history retirement are one atomic call, so a
    // failed history INSERT rolls the password change back rather than leaving
    // the new password with its predecessor un-retired.
    expect(h.setPasswordAndRetire).toHaveBeenCalledTimes(1);
    const [uid, newHash, prevHash] = h.setPasswordAndRetire.mock.calls[0] as [
      string,
      string,
      string,
      unknown,
    ];
    expect(uid).toBe('user-1');
    expect(prevHash).toBe(h.currentHash);
    expect(newHash).not.toBe(h.currentHash);
    // The old separate recordPrevious call is gone — retirement happens inside
    // the transaction now, not as a second best-effort write.
    expect(h.recordPrevious).not.toHaveBeenCalled();
  });


  it('rejects a reused password and never writes the new one', async () => {
    const h = await makeHarness({ reuseDetected: true });

    await expect(
      h.controller.changePassword(CURRENT_USER, dto),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.setPasswordAndRetire).not.toHaveBeenCalled();
    expect(h.setPassword).not.toHaveBeenCalled();
  });

  it('still rejects the CURRENT password by re-using it as the new one', async () => {
    // The rule is unchanged by N13 — only the mechanism is. The rejection now
    // comes from comparing the two plaintexts the request already carries,
    // which is exactly equivalent (the current password was just verified
    // against the live digest) and costs nothing.
    const h = await makeHarness();

    await expect(
      h.controller.changePassword(CURRENT_USER, {
        currentPassword: CURRENT,
        newPassword: CURRENT,
      } as ChangePasswordDto),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Rejected before any write, and without delegating to the history service.
    expect(h.setPassword).not.toHaveBeenCalled();
    expect(h.recordPrevious).not.toHaveBeenCalled();
    expect(h.assertNotReused).not.toHaveBeenCalled();
  });

  it('surfaces the same machine-readable reuse code however it was detected', async () => {
    const h = await makeHarness();

    const error = await h.controller
      .changePassword(CURRENT_USER, {
        currentPassword: CURRENT,
        newPassword: CURRENT,
      } as ChangePasswordDto)
      .catch((e: unknown) => e);

    // The web app localises on this code; the short-circuit must not become a
    // second, differently-shaped error the UI cannot recognise.
    const body = (error as BadRequestException).getResponse() as {
      code?: string;
    };
    expect(body.code).toBe('PASSWORD_REUSED');
  });
});

describe('UsersController.setPassword — password reuse', () => {
  const dto = { password: 'BrandNewPassw0rd!' } as SetPasswordDto;

  it('runs the reuse check on the federated first-password path', async () => {
    const h = await makeHarness({ mustSetPassword: true });

    await h.controller.setPassword(CURRENT_USER, dto);

    expect(h.assertNotReused).toHaveBeenCalledWith(
      'user-1',
      'BrandNewPassw0rd!',
      h.currentHash,
    );
    expect(h.setInitialPassword).toHaveBeenCalledTimes(1);
    // The replaced digest is the random placeholder, never a password the user
    // chose — retiring it would waste a retention slot.
    expect(h.recordPrevious).not.toHaveBeenCalled();
  });

  it('rejects a reused password and never sets the initial credential', async () => {
    const h = await makeHarness({ mustSetPassword: true, reuseDetected: true });

    await expect(
      h.controller.setPassword(CURRENT_USER, dto),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.setInitialPassword).not.toHaveBeenCalled();
  });
});
