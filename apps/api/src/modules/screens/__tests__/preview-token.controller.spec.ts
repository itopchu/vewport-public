import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { SystemRole } from '@vewport/shared-types';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PreviewTokenController } from '../preview-token.controller';
import type { IceConfig, PreviewTokenService } from '../preview-token.service';

/**
 * Unit tests for {@link PreviewTokenController}.
 *
 * The route handler is thin — it forwards the authenticated user id to
 * {@link PreviewTokenService.getEffectiveIceServers} and wraps the
 * result in the standard `ApiSuccessResponse` envelope. We assert
 * exactly that, plus that the JWT guard is wired so anonymous callers
 * are rejected at the framework level.
 */
function makeService(stub: IceConfig): PreviewTokenService {
  return {
    getEffectiveIceServers: jest.fn(() => stub),
    issueTurnCredential: jest.fn(),
  } as unknown as PreviewTokenService;
}

const FAKE_USER: AuthenticatedUser = {
  id: 'user-1',
  email: 'user-1@example.com',
  systemRole: SystemRole.USER,
  mustSetPassword: false,
  emailVerified: true,
};

describe('PreviewTokenController', () => {
  it('returns the ApiSuccessResponse envelope with the service-provided ICE config', () => {
    const stub: IceConfig = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        {
          urls: ['turn:turn.example.com:3478?transport=udp'],
          username: '1761395999:user-1',
          credential: 'fake-base64-credential',
        },
      ],
      turnExpiresAt: 1761395999,
    };
    const service = makeService(stub);
    const controller = new PreviewTokenController(service);

    const response = controller.getIceServers(FAKE_USER);

    expect(response).toEqual({ success: true, data: stub });
    // Service was called exactly once with the authenticated user id —
    // this is the binding that makes Coturn-side audit logs traceable.
    expect(service.getEffectiveIceServers).toHaveBeenCalledTimes(1);
    expect(service.getEffectiveIceServers).toHaveBeenCalledWith('user-1');
  });

  it('protects the route with JwtAuthGuard at the class level', () => {
    // `@UseGuards(JwtAuthGuard)` writes to the GUARDS_METADATA key on
    // the controller class. Reading it back here proves anonymous
    // callers will be rejected by Nest before our handler runs.
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      PreviewTokenController,
    ) as ReadonlyArray<unknown> | undefined;

    expect(guards).toBeDefined();
    expect(Array.isArray(guards)).toBe(true);
    expect(guards).toContain(JwtAuthGuard);
  });
});
