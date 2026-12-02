import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SystemRole } from '@vewport/shared-types';

/**
 * Guard rails for a platform-role change, kept pure so they're unit
 * tested independently of the controller/DB. Throws on a disallowed
 * change; returns for a no-op or an allowed change.
 *
 * Rules:
 *  - You can never change your own platform role (prevents accidental
 *    self-lockout and makes the "last admin" check meaningful).
 *  - The last remaining SUPER_ADMIN can't be demoted (no lockout).
 *  - Same-role is a no-op (idempotent).
 */
export function assertRoleChangeAllowed(p: {
  actorId: string;
  targetId: string;
  currentRole: SystemRole;
  nextRole: SystemRole;
  superAdminCount: number;
}): void {
  if (p.actorId === p.targetId) {
    throw new ForbiddenException(
      'You cannot change your own platform role',
    );
  }
  if (p.currentRole === p.nextRole) {
    return;
  }
  const demotingAdmin =
    p.currentRole === SystemRole.SUPER_ADMIN &&
    p.nextRole !== SystemRole.SUPER_ADMIN;
  if (demotingAdmin && p.superAdminCount <= 1) {
    throw new BadRequestException(
      'Cannot remove the last platform administrator',
    );
  }
}
