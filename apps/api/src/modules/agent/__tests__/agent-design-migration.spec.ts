import { ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import { SystemRole } from '@vewport/shared-types';
import { AgentController } from '../agent.controller';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import type { DesignsService } from '../../designs/designs.service';
import type { ScreensService } from '../../screens/screens.service';
import type { MediaService } from '../../media/media.service';

const user: AuthenticatedUser = { id: 'owner', email: 'synthetic@example.test', systemRole: SystemRole.USER, mustSetPassword: false, emailVerified: true };
const input = { name: 'Menu', blocks: [{ type: 'body' as const, text: 'Soup' }] };
describe('Legacy Agent design creation migration gate', () => {
  it('refuses direct key creation before the old service mutation', async () => {
    const designs = { createFromSpec: jest.fn() }, controller = new AgentController({} as ScreensService, {} as MediaService, designs as unknown as DesignsService);
    await expect(controller.createDesign('org', user, input, { apiKeyId: 'key' } as Request)).rejects.toBeInstanceOf(ConflictException);
    expect(designs.createFromSpec).not.toHaveBeenCalled();
  });
  it('keeps native JWT creation available through the shared domain service', async () => {
    const designs = { createFromSpec: jest.fn(async () => ({ id: 'draft', name: 'Menu' })) }, controller = new AgentController({} as ScreensService, {} as MediaService, designs as unknown as DesignsService);
    expect(await controller.createDesign('org', user, input, {} as Request)).toEqual({ success: true, data: { id: 'draft', name: 'Menu' } });
  });
});
