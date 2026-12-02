import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { validate } from 'class-validator';
import { SystemRole } from '@vewport/shared-types';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import { AgentOperationsController } from '../agent-operations.controller';
import type { AgentOperationsService } from '../agent-operations.service';
import { ReserveAgentOperationDto } from '../dto/reserve-agent-operation.dto';

const user: AuthenticatedUser = { id: 'actor', email: 'synthetic@example.test', systemRole: SystemRole.USER, mustSetPassword: false, emailVerified: true };
const input = { clientNonce: '00000000-0000-4000-8000-000000000001', action: 'create_design' as const, requestFingerprint: 'a'.repeat(64) };

describe('Agent operation route boundaries', () => {
  it('requires an actual creating API-key principal; JWT cannot fabricate it', async () => {
    const reserve = jest.fn(), controller = new AgentOperationsController({ reserve } as unknown as AgentOperationsService);
    await expect(controller.reserve('org', user, {} as Request, input)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(reserve).not.toHaveBeenCalled();
  });
  it('nonce recovery delegates only a scoped read, never reservation', async () => {
    const read = jest.fn().mockResolvedValue({ id: 'identity' }), reserve = jest.fn();
    const controller = new AgentOperationsController({ read, reserve } as unknown as AgentOperationsService);
    expect(await controller.recover('org', user, { apiKeyId: 'original-key' } as Request, input.clientNonce)).toEqual({ success: true, data: { id: 'identity' } });
    expect(read).toHaveBeenCalledWith({ orgId: 'org', userId: user.id, apiKeyId: 'original-key' }, { clientNonce: input.clientNonce });
    expect(reserve).not.toHaveBeenCalled();
  });
  it.each([{ clientNonce: '../escape' }, { clientNonce: '00000000-0000-1000-8000-000000000001' }, { action: 'execute' }, { requestFingerprint: 'A'.repeat(64) }, { requestFingerprint: 'short' }])('validates metadata input %j', async invalid => {
    expect((await validate(Object.assign(new ReserveAgentOperationDto(), { ...input, ...invalid }))).length).toBeGreaterThan(0);
  });
});
