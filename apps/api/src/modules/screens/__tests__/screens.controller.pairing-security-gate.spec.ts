import { ForbiddenException } from '@nestjs/common';
import { OrgRole, ScreenOrientation, ScreenStatus, SystemRole } from '@vewport/shared-types';
import { Screen } from '../entities/screen.entity';
import { ScreensController } from '../screens.controller';
import type { UpdateScreenDto } from '../dto/update-screen.dto';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import type { Membership } from '../../organizations/entities/membership.entity';

/**
 * ADR 175 — the per-screen pairing-security overrides (`pairingLocked`,
 * `disconnectPin`) on PATCH /v1/screens/:id are OWNER-only, matching their
 * org-level defaults on PATCH /v1/organizations/me (a @Roles(OWNER) route).
 * The route itself stays OWNER/ADMIN/EDITOR for ordinary metadata, so the
 * gate is FIELD-level in the controller: the mere presence of either key from
 * a non-OWNER (non-SUPER_ADMIN) caller is a 403 BEFORE any service call.
 */
describe('ScreensController.update — OWNER-only pairing-security field gate (ADR 175)', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';

  function buildScreen(): Screen {
    const s = new Screen();
    s.id = SCREEN_ID;
    s.organizationId = ORG_ID;
    s.siteId = 'site-1';
    s.name = 'Lobby';
    s.slug = 'lobby';
    s.orientation = ScreenOrientation.LANDSCAPE;
    s.resolutionW = 1920;
    s.resolutionH = 1080;
    s.status = ScreenStatus.ONLINE;
    s.enabled = true;
    s.forceFullscreen = false;
    s.pairingLocked = null;
    s.disconnectPinHash = null;
    s.isSample = false;
    s.tokenHash = null;
    s.lastSeenAt = null;
    s.lastIp = null;
    s.userAgent = null;
    s.currentGroupId = null;
    s.currentPlaylistId = null;
    s.metadata = {};
    s.createdAt = new Date('2026-07-01T00:00:00.000Z');
    s.updatedAt = new Date('2026-07-01T00:00:00.000Z');
    return s;
  }

  function makeController(): {
    controller: ScreensController;
    updateMock: jest.Mock;
  } {
    const updateMock = jest.fn(async () => buildScreen());
    const controller = new ScreensController(
      { update: updateMock } as unknown as never, // screens
      {} as never, // schedulesService
      {} as never, // snapshots
      { get: jest.fn(() => false) } as never, // config
    );
    return { controller, updateMock };
  }

  function user(systemRole: SystemRole = SystemRole.USER): AuthenticatedUser {
    return { id: 'user-1', systemRole } as AuthenticatedUser;
  }

  function membership(role: OrgRole): Membership {
    return { role } as Membership;
  }

  it.each([OrgRole.ADMIN, OrgRole.EDITOR])(
    '403s a %s sending pairingLocked — before any service call',
    async (role) => {
      const { controller, updateMock } = makeController();

      await expect(
        controller.update(ORG_ID, user(), membership(role), SCREEN_ID, {
          pairingLocked: true,
        } as UpdateScreenDto),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(updateMock).not.toHaveBeenCalled();
    },
  );

  it('403s an EDITOR sending disconnectPin (set AND clear are both gated)', async () => {
    const { controller, updateMock } = makeController();

    await expect(
      controller.update(ORG_ID, user(), membership(OrgRole.EDITOR), SCREEN_ID, {
        disconnectPin: '1234',
      } as UpdateScreenDto),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.update(ORG_ID, user(), membership(OrgRole.EDITOR), SCREEN_ID, {
        disconnectPin: null,
      } as UpdateScreenDto),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(updateMock).not.toHaveBeenCalled();
  });

  it('lets the OWNER set both override fields', async () => {
    const { controller, updateMock } = makeController();

    const result = await controller.update(
      ORG_ID,
      user(),
      membership(OrgRole.OWNER),
      SCREEN_ID,
      { pairingLocked: true, disconnectPin: '1234' } as UpdateScreenDto,
    );

    expect(result.success).toBe(true);
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('lets a platform SUPER_ADMIN through regardless of org role (regulatory access)', async () => {
    const { controller, updateMock } = makeController();

    await controller.update(
      ORG_ID,
      user(SystemRole.SUPER_ADMIN),
      membership(OrgRole.VIEWER),
      SCREEN_ID,
      { pairingLocked: false } as UpdateScreenDto,
    );

    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT gate ordinary metadata — an EDITOR rename still goes through', async () => {
    const { controller, updateMock } = makeController();

    await controller.update(
      ORG_ID,
      user(),
      membership(OrgRole.EDITOR),
      SCREEN_ID,
      { name: 'Lobby renamed' } as UpdateScreenDto,
    );

    expect(updateMock).toHaveBeenCalledTimes(1);
  });
});
