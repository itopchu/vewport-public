import { SystemRole } from '@vewport/shared-types';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import { ScreenDiagnosticsController } from '../screen-diagnostics.controller';

/**
 * FIX 3 regression — GET :id/diagnostics must pass the per-client ownership
 * scope to ScreensService.findOne (defense-in-depth parity with every sibling
 * screen read), not just the bare (orgId, id). Cross-tenant is already blocked
 * by orgId; this asserts the ownership arg is threaded so a non-owner in the
 * same org is 404'd identically to the other read endpoints.
 */
describe('ScreenDiagnosticsController.list — ownership scope (FIX 3)', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';

  function makeUser(systemRole: SystemRole): AuthenticatedUser {
    return {
      id: 'user-9',
      email: 'op@example.com',
      systemRole,
      mustSetPassword: false,
      emailVerified: true,
    };
  }

  function makeCtrl(): {
    ctrl: ScreenDiagnosticsController;
    findOne: jest.Mock;
    listForScreen: jest.Mock;
  } {
    const findOne = jest.fn(async () => ({ id: SCREEN_ID }));
    const listForScreen = jest.fn(async () => []);
    const diagnostics = { listForScreen } as never;
    const screens = { findOne } as never;
    const ctrl = new ScreenDiagnosticsController(diagnostics, screens);
    return { ctrl, findOne, listForScreen };
  }

  it('passes { userId, isSuperAdmin:false } to findOne for a normal user', async () => {
    const { ctrl, findOne, listForScreen } = makeCtrl();
    await ctrl.list(ORG_ID, makeUser(SystemRole.USER), SCREEN_ID);
    expect(findOne).toHaveBeenCalledWith(ORG_ID, SCREEN_ID, {
      userId: 'user-9',
      isSuperAdmin: false,
    });
    expect(listForScreen).toHaveBeenCalledWith(ORG_ID, SCREEN_ID);
  });

  it('sets isSuperAdmin:true for a SUPER_ADMIN caller', async () => {
    const { ctrl, findOne } = makeCtrl();
    await ctrl.list(ORG_ID, makeUser(SystemRole.SUPER_ADMIN), SCREEN_ID);
    expect(findOne).toHaveBeenCalledWith(ORG_ID, SCREEN_ID, {
      userId: 'user-9',
      isSuperAdmin: true,
    });
  });
});
