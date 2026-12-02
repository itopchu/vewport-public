import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SystemRole } from '@vewport/shared-types';
import { assertRoleChangeAllowed } from '../role-change';

const base = {
  actorId: 'admin-1',
  targetId: 'user-2',
  currentRole: SystemRole.USER,
  nextRole: SystemRole.SUPER_ADMIN,
  superAdminCount: 1,
};

describe('assertRoleChangeAllowed', () => {
  it('allows promoting a normal user to super-admin', () => {
    expect(() => assertRoleChangeAllowed(base)).not.toThrow();
  });

  it('blocks changing your own role', () => {
    expect(() =>
      assertRoleChangeAllowed({ ...base, targetId: 'admin-1' }),
    ).toThrow(ForbiddenException);
  });

  it('is a no-op when the role is unchanged', () => {
    expect(() =>
      assertRoleChangeAllowed({
        ...base,
        currentRole: SystemRole.SUPER_ADMIN,
        nextRole: SystemRole.SUPER_ADMIN,
        superAdminCount: 1,
      }),
    ).not.toThrow();
  });

  it('blocks demoting the last super-admin', () => {
    expect(() =>
      assertRoleChangeAllowed({
        ...base,
        currentRole: SystemRole.SUPER_ADMIN,
        nextRole: SystemRole.USER,
        superAdminCount: 1,
      }),
    ).toThrow(BadRequestException);
  });

  it('allows demoting an admin when others remain', () => {
    expect(() =>
      assertRoleChangeAllowed({
        ...base,
        currentRole: SystemRole.SUPER_ADMIN,
        nextRole: SystemRole.USER,
        superAdminCount: 2,
      }),
    ).not.toThrow();
  });
});
