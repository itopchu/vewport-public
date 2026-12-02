import { Reflector } from '@nestjs/core';
import { OrgRole } from '@vewport/shared-types';
import { ROLES_KEY } from '../../../common/decorators/roles.decorator';
import { WidgetPluginsController } from '../widget-plugins.controller';

/**
 * ADR 183 — the install/update/delete surface must be ADMIN+ (a plugin ships
 * code to every screen). Read the @Roles metadata straight off each handler so
 * a future edit that widens the role is caught by the gate.
 */
describe('WidgetPluginsController — role guards', () => {
  const reflector = new Reflector();
  const rolesOf = (handler: unknown): OrgRole[] =>
    reflector.get<OrgRole[]>(ROLES_KEY, handler as never) ?? [];

  it('restricts install to OWNER + ADMIN', () => {
    expect(rolesOf(WidgetPluginsController.prototype.install).sort()).toEqual(
      [OrgRole.ADMIN, OrgRole.OWNER].sort(),
    );
  });

  it('restricts update to OWNER + ADMIN', () => {
    expect(rolesOf(WidgetPluginsController.prototype.update).sort()).toEqual(
      [OrgRole.ADMIN, OrgRole.OWNER].sort(),
    );
  });

  it('restricts delete to OWNER + ADMIN', () => {
    expect(rolesOf(WidgetPluginsController.prototype.remove).sort()).toEqual(
      [OrgRole.ADMIN, OrgRole.OWNER].sort(),
    );
  });

  it('allows any org role to LIST', () => {
    expect(rolesOf(WidgetPluginsController.prototype.list)).toContain(OrgRole.VIEWER);
  });
});
