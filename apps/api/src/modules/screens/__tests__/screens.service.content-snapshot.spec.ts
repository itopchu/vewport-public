import 'reflect-metadata';
import type { EntityManager } from 'typeorm';
import { AlertContentKind, AlertStatus, ScheduleContentType } from '@vewport/shared-types';
import { Organization } from '../../organizations/entities/organization.entity';
import { Playlist } from '../../playlists/entities/playlist.entity';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const SID = '22222222-2222-4222-8222-222222222222';
const PID = '33333333-3333-4333-8333-333333333333';
const AT = new Date('2026-11-02T10:00:00.000Z');

function fixture(
  options: {
    organization?: Partial<Organization> | null;
    screen?: Partial<Screen> | null;
    isolation?: string;
    transactionActive?: boolean;
    alert?: Record<string, unknown>;
  } = {},
) {
  const screen =
    options.screen === null
      ? null
      : {
          id: SID,
          organizationId: ORG,
          enabled: true,
          currentPlaylistId: PID,
          emergencyOverrideAlertId: null,
          emergencyOverrideUrl: null,
          moderationDisabledAt: null,
          ...options.screen,
        };
  const organization =
    options.organization === null
      ? null
      : {
          id: ORG,
          suspendedAt: null,
          settings: { timezone: 'Europe/Amsterdam' },
          defaultContentPlaylistId: null,
          ...options.organization,
        };
  const screenFind = jest.fn(async () => screen);
  const alertFind = jest.fn(async () => options.alert ?? null);
  const managerFind = jest.fn(async (entity: unknown) => {
    if (entity === Organization) return organization;
    if (entity === Playlist) return { id: PID };
    throw new Error('Unexpected entity read');
  });
  const query = jest.fn(async () => [{ isolation: options.isolation ?? 'repeatable read' }]);
  const manager = {
    queryRunner: { isTransactionActive: options.transactionActive ?? true },
    query,
    findOne: managerFind,
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Screen) return { findOne: screenFind };
      return { findOne: alertFind };
    }),
  } as unknown as EntityManager;
  const forbidden = jest.fn(() => {
    throw new Error('Escaped supplied manager');
  });
  const findCandidates = jest.fn(async () => []);
  const resolveActive = jest.fn(() => ({ winning: null, nextBoundaryAt: null }));
  const service = Object.assign(Object.create(ScreensService.prototype) as object, {
    screenRepo: { findOne: forbidden, manager: { findOne: forbidden } },
    organizations: { findById: forbidden },
    playlistsLookup: { resolveForPlayer: forbidden },
    alertRepo: { findOne: forbidden },
    schedulesLookup: { findCandidatesForScreen: findCandidates },
    scheduleResolver: { resolveActive },
  }) as unknown as ScreensService;
  return {
    service,
    manager,
    query,
    managerFind,
    screenFind,
    alertFind,
    forbidden,
    findCandidates,
    resolveActive,
    resolve: (at = AT) =>
      service.resolveContentIdentityForScreen(ORG, SID, {
        metadataSnapshot: { manager, at },
        // Same-ID preloads are deliberately stale; strict reads must ignore them.
        screen: { id: SID, organizationId: ORG, enabled: false } as Screen,
        org: { id: ORG, suspendedAt: AT } as Organization,
      }),
  };
}

describe('ScreensService metadata snapshots', () => {
  it('uses only the supplied connection and explicit instant, ignoring even same-ID preloads', async () => {
    const f = fixture();
    expect(await f.resolve()).toMatchObject({ contentKind: 'playlist', contentId: PID });
    expect(f.forbidden).not.toHaveBeenCalled();
    expect(f.findCandidates).toHaveBeenCalledWith(ORG, SID, f.manager);
    expect(f.resolveActive).toHaveBeenCalledWith([], AT, 'UTC');
    expect(f.managerFind).toHaveBeenCalledWith(Playlist, {
      where: { id: PID, organizationId: ORG },
      select: { id: true },
    });
    const screenSelection = f.screenFind.mock.calls[0];
    expect(screenSelection).toBeDefined();
    expect(f.screenFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SID, organizationId: ORG },
        select: expect.not.objectContaining({ tokenHash: true }),
      }),
    );
  });

  it.each(['read committed', 'read uncommitted', 'unexpected'])(
    'rejects insufficient isolation: %s',
    async (isolation) => {
      const f = fixture({ isolation });
      await expect(f.resolve()).rejects.toThrow('requires repeatable read or serializable');
      expect(f.screenFind).not.toHaveBeenCalled();
      expect(f.forbidden).not.toHaveBeenCalled();
    },
  );

  it('accepts a serializable caller transaction', async () => {
    const f = fixture({ isolation: 'serializable' });
    expect((await f.resolve()).contentId).toBe(PID);
  });

  it('rejects a nontransactional manager before any query', async () => {
    const f = fixture({ transactionActive: false });
    await expect(f.resolve()).rejects.toThrow('Invalid metadata snapshot context');
    expect(f.query).not.toHaveBeenCalled();
    expect(f.screenFind).not.toHaveBeenCalled();
  });

  it('rejects content hydration in snapshot mode before any query', async () => {
    const f = fixture();
    await expect(
      f.service.resolveActiveContentForScreen(ORG, SID, {
        metadataSnapshot: { manager: f.manager, at: AT },
      }),
    ).rejects.toThrow('Invalid metadata snapshot context');
    expect(f.query).not.toHaveBeenCalled();
    expect(f.forbidden).not.toHaveBeenCalled();
  });

  it('rejects an invalid evaluation instant before any query', async () => {
    const f = fixture();
    await expect(f.resolve(new Date('invalid'))).rejects.toThrow(
      'Invalid metadata snapshot context',
    );
    expect(f.query).not.toHaveBeenCalled();
  });

  it('copies the evaluation instant before the first async read', async () => {
    const f = fixture();
    const at = new Date(AT);
    f.query.mockImplementationOnce(async () => {
      at.setUTCFullYear(2030);
      return [{ isolation: 'repeatable read' }];
    });
    await f.resolve(at);
    expect(f.resolveActive).toHaveBeenCalledWith([], AT, 'UTC');
  });

  it('fails closed when the organization is missing, even on a disabled screen', async () => {
    const f = fixture({ organization: null, screen: { enabled: false } });
    await expect(f.resolve()).rejects.toThrow('organization is unavailable');
    expect(f.forbidden).not.toHaveBeenCalled();
  });

  it('does not fall back to another connection after a failed required read', async () => {
    const f = fixture();
    f.managerFind.mockRejectedValueOnce(new Error('synthetic read failure'));
    await expect(f.resolve()).rejects.toThrow('synthetic read failure');
    expect(f.forbidden).not.toHaveBeenCalled();
  });

  it('uses the same missing/foreign-screen refusal', async () => {
    const f = fixture({ screen: null });
    await expect(f.resolve()).rejects.toThrow('Screen not found');
    expect(f.forbidden).not.toHaveBeenCalled();
  });

  it('rejects invalid configured organization and schedule timezones instead of substituting UTC', async () => {
    const f = fixture({ organization: { settings: { timezone: 'Invalid/Zone' } } });
    f.findCandidates.mockResolvedValueOnce([{ id: 'schedule', timezone: null }] as never);
    await expect(f.resolve()).rejects.toThrow('timezone is invalid');
    const g = fixture();
    g.findCandidates.mockResolvedValueOnce([{ id: 'schedule', timezone: 'Invalid/Zone' }] as never);
    await expect(g.resolve()).rejects.toThrow('timezone is invalid');
    expect(f.resolveActive).not.toHaveBeenCalled();
    expect(g.resolveActive).not.toHaveBeenCalled();
  });

  it('passes the actual organization zone to schedule evaluation at the server instant', async () => {
    const f = fixture();
    f.findCandidates.mockResolvedValueOnce([{ id: 'schedule', timezone: null }] as never);
    f.resolveActive.mockReturnValueOnce({
      winning: { id: 'schedule', contentType: ScheduleContentType.SLEEP },
      nextBoundaryAt: null,
    } as never);
    expect(await f.resolve()).toMatchObject({ contentKind: 'sleep', scheduleId: 'schedule' });
    expect(f.resolveActive).toHaveBeenCalledWith(expect.any(Array), AT, 'Europe/Amsterdam');
  });

  it.each([
    [AlertContentKind.DESIGN, 'design', 'alert'],
    [AlertContentKind.URL, 'livestream', 'https://example.test/alert'],
    [AlertContentKind.MEDIA, 'livestream', 'https://example.test/alert.mp4'],
  ])('reads only metadata for an ACTIVE %s alert', async (contentKind, kind, id) => {
    const f = fixture({
      screen: { emergencyOverrideAlertId: 'alert' },
      alert: {
        id: 'alert',
        status: AlertStatus.ACTIVE,
        contentKind,
        contentUrl: 'https://example.test/alert',
        contentMediaUrl: 'https://example.test/alert.mp4',
      },
    });
    expect(await f.resolve()).toMatchObject({ contentKind: kind, contentId: id });
    expect(f.alertFind).toHaveBeenCalledWith({
      where: { id: 'alert', organizationId: ORG },
      select: {
        id: true,
        status: true,
        contentKind: true,
        contentUrl: true,
        contentMediaUrl: true,
      },
    });
    expect(f.findCandidates).not.toHaveBeenCalled();
    expect(f.forbidden).not.toHaveBeenCalled();
  });
});
