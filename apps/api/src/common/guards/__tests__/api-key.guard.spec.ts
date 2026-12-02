import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { OrgRole, SystemRole } from '@vewport/shared-types';
import { ApiKeyGuard } from '../api-key.guard';
import type { ApiKey } from '../../../modules/api-keys/entities/api-key.entity';
import type { Membership } from '../../../modules/organizations/entities/membership.entity';

interface MutableRequest {
  headers: Record<string, string | string[] | undefined>;
  apiKeyId?: string;
  orgId?: string;
  orgRole?: OrgRole;
  membership?: Membership;
  user?: {
    id: string;
    email: string;
    systemRole: SystemRole;
  };
}

function makeContext(req: MutableRequest): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: <T>(): T => req as unknown as T,
      getResponse: <T>(): T => ({}) as unknown as T,
      getNext: <T>(): T => ({}) as unknown as T,
    }),
    getHandler: () => () => undefined,
    getClass: () => class {},
    getArgs: () => [] as unknown[],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
    getType: () => 'http',
  } as unknown as ExecutionContext;
}

function makeApiKey(partial: Partial<ApiKey> = {}): ApiKey {
  return {
    id: 'key-1',
    organizationId: 'org-1',
    name: 'test',
    keyHash: 'h',
    prefix: 'sc_live_aaaa',
    scopes: [],
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date(),
    createdByUserId: 'user-1',
    ...partial,
  } as unknown as ApiKey;
}

function makeMembership(): Membership {
  return {
    id: 'mem-1',
    userId: 'user-1',
    organizationId: 'org-1',
    role: OrgRole.ADMIN,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as Membership;
}

function buildGuard(overrides: {
  findByKey?: jest.Mock;
  findMembership?: jest.Mock;
  findById?: jest.Mock;
} = {}): ApiKeyGuard {
  const apiKeys = {
    findByKey:
      overrides.findByKey ?? jest.fn(async (_k: string) => makeApiKey()),
  };
  const organizations = {
    findMembership:
      overrides.findMembership ??
      jest.fn(async () => makeMembership()),
  };
  const users = {
    findById:
      overrides.findById ??
      jest.fn(async (_id: string) => ({
        id: 'user-1',
        email: 'u@example.com',
        systemRole: SystemRole.USER,
        disabledAt: null,
        deletedAt: null,
      })),
  };
  return new ApiKeyGuard(
    apiKeys as unknown as ConstructorParameters<typeof ApiKeyGuard>[0],
    organizations as unknown as ConstructorParameters<typeof ApiKeyGuard>[1],
    users as unknown as ConstructorParameters<typeof ApiKeyGuard>[2],
  );
}

describe('ApiKeyGuard', () => {
  it('1) returns false when the X-API-Key header is missing', async () => {
    const guard = buildGuard();
    const req: MutableRequest = { headers: {} };
    const result = await guard.canActivate(makeContext(req));
    expect(result).toBe(false);
    expect(req.orgId).toBeUndefined();
    expect(req.user).toBeUndefined();
  });

  it('2) throws UnauthorizedException with code API_KEY_INVALID on unknown key', async () => {
    const guard = buildGuard({ findByKey: jest.fn(async () => null) });
    const req: MutableRequest = { headers: { 'x-api-key': 'sc_live_bogusbogusbogusbogus' } };

    try {
      await guard.canActivate(makeContext(req));
      fail('expected UnauthorizedException');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(UnauthorizedException);
      const payload = (error as UnauthorizedException).getResponse() as {
        code?: string;
        message?: string;
      };
      expect(payload.code).toBe('API_KEY_INVALID');
    }
  });

  it('3) populates request.user, request.orgId, request.orgRole on a valid key', async () => {
    const guard = buildGuard();
    const req: MutableRequest = {
      headers: { 'x-api-key': 'sc_live_validvalidvalidvalidvali' },
    };
    const result = await guard.canActivate(makeContext(req));
    expect(result).toBe(true);
    expect(req.orgId).toBe('org-1');
    expect(req.orgRole).toBe(OrgRole.ADMIN);
    expect(req.user).toEqual({
      id: 'user-1',
      email: 'u@example.com',
      systemRole: SystemRole.USER,
    });
    expect(req.apiKeyId).toBe('key-1');
  });

  it('4) rejects with API_KEY_INVALID when the creator is no longer an active member', async () => {
    const guard = buildGuard({
      findMembership: jest.fn(async () => null),
    });
    const req: MutableRequest = {
      headers: { 'x-api-key': 'sc_live_validvalidvalidvalidvali' },
    };
    try {
      await guard.canActivate(makeContext(req));
      fail('expected UnauthorizedException');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(UnauthorizedException);
      const payload = (error as UnauthorizedException).getResponse() as {
        code?: string;
      };
      expect(payload.code).toBe('API_KEY_INVALID');
    }
  });

  it.each(['disabledAt', 'deletedAt'] as const)(
    'rejects a creator with %s despite a valid key and active membership',
    async (field) => {
      const guard = buildGuard({
        findById: jest.fn(async () => ({
          id: 'user-1',
          email: 'u@example.com',
          systemRole: SystemRole.USER,
          disabledAt: null,
          deletedAt: null,
          [field]: new Date('2026-11-01T00:00:00Z'),
        })),
      });
      const req: MutableRequest = { headers: { 'x-api-key': 'sc_live_test' } };

      await expect(guard.canActivate(makeContext(req))).rejects.toMatchObject({
        response: { code: 'API_KEY_INVALID' },
        status: 401,
      });
      expect(req.user).toBeUndefined();
      expect(req.orgId).toBeUndefined();
      expect(req.apiKeyId).toBeUndefined();
    },
  );

  it('rechecks creator status on each request and accepts a reinstated creator', async () => {
    const user = {
      id: 'user-1',
      email: 'u@example.com',
      systemRole: SystemRole.USER,
      disabledAt: null as Date | null,
      deletedAt: null,
    };
    const findById = jest.fn(async () => user);
    const guard = buildGuard({ findById });
    const request = (): MutableRequest => ({ headers: { 'x-api-key': 'sc_live_test' } });

    await expect(guard.canActivate(makeContext(request()))).resolves.toBe(true);
    user.disabledAt = new Date('2026-11-01T00:00:00Z');
    await expect(guard.canActivate(makeContext(request()))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    user.disabledAt = null;
    await expect(guard.canActivate(makeContext(request()))).resolves.toBe(true);
    expect(findById).toHaveBeenCalledTimes(3);
  });
});
