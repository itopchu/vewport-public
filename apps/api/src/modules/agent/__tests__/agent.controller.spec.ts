import { MediaType, SystemRole } from '@vewport/shared-types';
import type { AuthenticatedUser } from '../../auth/types/authenticated-user';
import type { DesignsService } from '../../designs/designs.service';
import { ListMediaQueryDto } from '../../media/dto/list-media-query.dto';
import type { MediaService } from '../../media/media.service';
import { ListScreensQueryDto } from '../../screens/dto/list-screens-query.dto';
import type { ScreensService } from '../../screens/screens.service';
import { AgentController } from '../agent.controller';

const USER: AuthenticatedUser = {
  id: 'creator-1',
  email: 'creator@example.test',
  systemRole: SystemRole.USER,
  mustSetPassword: false,
  emailVerified: true,
};

describe('AgentController discovery pages', () => {
  const screens = { findAll: jest.fn() };
  const media = { findAll: jest.fn() };
  const controller = new AgentController(
    screens as unknown as ScreensService,
    media as unknown as MediaService,
    {} as DesignsService,
  );

  beforeEach(() => jest.resetAllMocks());

  it('preserves screen pagination and the caller ownership filter on later pages', async () => {
    const query = Object.assign(new ListScreensQueryDto(), { page: 2, pageSize: 1 });
    const screen = {
      id: 'screen-2', name: 'Back room', slug: 'back-room',
      status: 'offline', currentPlaylistId: null,
    };
    const meta = { page: 2, pageSize: 1, total: 2, totalPages: 2 };
    screens.findAll.mockResolvedValue({ data: [screen], meta });

    const result = await controller.listScreens('org-1', USER, query);

    expect(result).toEqual({ success: true, data: [screen], meta });
    expect(screens.findAll).toHaveBeenCalledWith('org-1', query, {
      userId: USER.id, isSuperAdmin: false,
    });
  });

  it('exposes the next media cursor and accepts it without dropping ownership', async () => {
    const first = new ListMediaQueryDto();
    const next = Object.assign(new ListMediaQueryDto(), { cursor: 'opaque-next' });
    const asset = {
      id: 'asset-1', originalName: 'Menu', mediaType: MediaType.IMAGE,
      width: 1920, height: 1080,
    };
    media.findAll
      .mockResolvedValueOnce({ data: [asset], nextCursor: 'opaque-next', hasMore: true, pageSize: 24 })
      .mockResolvedValueOnce({ data: [], nextCursor: null, hasMore: false, pageSize: 24 });

    const firstResult = await controller.listMedia('org-1', USER, first);
    const lastResult = await controller.listMedia('org-1', USER, next);

    expect(firstResult).toEqual({
      success: true,
      data: [{ id: asset.id, name: 'Menu', mediaType: MediaType.IMAGE, width: 1920, height: 1080 }],
      meta: { nextCursor: 'opaque-next', hasMore: true, pageSize: 24 },
    });
    expect(lastResult).toEqual({
      success: true, data: [], meta: { nextCursor: null, hasMore: false, pageSize: 24 },
    });
    expect(media.findAll).toHaveBeenLastCalledWith('org-1', next, {
      userId: USER.id, isSuperAdmin: false,
    });
  });
});
