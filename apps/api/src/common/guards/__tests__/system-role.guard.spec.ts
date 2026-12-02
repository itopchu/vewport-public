import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { SystemRole } from '@vewport/shared-types';
import { SystemRoleGuard } from '../system-role.guard';

function ctx(user: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('SystemRoleGuard', () => {
  const guard = new SystemRoleGuard();

  it('allows a SUPER_ADMIN', () => {
    expect(
      guard.canActivate(
        ctx({ id: 'u1', email: 'a@b.c', systemRole: SystemRole.SUPER_ADMIN }),
      ),
    ).toBe(true);
  });

  it('rejects a normal USER', () => {
    expect(() =>
      guard.canActivate(
        ctx({ id: 'u1', email: 'a@b.c', systemRole: SystemRole.USER }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('rejects an unauthenticated request', () => {
    expect(() => guard.canActivate(ctx(undefined))).toThrow(
      ForbiddenException,
    );
  });
});
