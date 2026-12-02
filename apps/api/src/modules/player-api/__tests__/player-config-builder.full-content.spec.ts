import 'reflect-metadata';
import { OrgPlan, ScreenOrientation, ScreenStatus, TransitionType, type DesignData, type ScreenContentPayload } from '@vewport/shared-types';
import { PlayerConfigBuilder } from '../player-config.builder';
import { Screen } from '../../screens/entities/screen.entity';
import { Organization } from '../../organizations/entities/organization.entity';

const canvas: DesignData = {
  version: 1, width: 1920, height: 1080, backgroundColor: 'rgb(127,29,29)',
  canvasJSON: { objects: [] }, layerConfig: [], animationConfig: {},
  metadata: { lastModified: '2026-11-04T00:00:00Z', engineVersion: 'fixture' },
};

function fixture() {
  const designRepo = { findOne: jest.fn(async () => null) };
  const builder = new PlayerConfigBuilder(
    {} as never, designRepo as never, {} as never,
    { get: jest.fn(() => false) } as never,
    { listOrgFonts: jest.fn(async () => []) } as never,
    { listForPlayer: jest.fn(async () => []) } as never,
  );
  const screen = Object.assign(new Screen(), { id: 'screen-1', organizationId: 'org-1', slug: 'lobby', name: 'Lobby', orientation: ScreenOrientation.LANDSCAPE, status: ScreenStatus.ONLINE, resolutionW: 1920, resolutionH: 1080, metadata: {} });
  const org = Object.assign(new Organization(), { id: 'org-1', name: 'Fixture', plan: OrgPlan.FREE, branding: null });
  const build = (payload: ScreenContentPayload) => builder.buildFromResolved(screen, org, { payload, scheduleId: null, nextBoundaryAt: null });
  return { screen, designRepo, build };
}

describe('player config full winning content', () => {
  it('keeps a baked alert design that has no ordinary designs row', async () => {
    const f = fixture(); f.screen.emergencyOverrideAlertId = 'alert-1';
    const payload: ScreenContentPayload = { kind: 'design', design: canvas, designId: 'alert-1', designName: 'Emergency', assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' };
    const config = await f.build(payload);
    expect(config.activeDesign).toBeNull();
    expect(config.lastContent).toBe(payload);
  });

  it('keeps the explicit sleep state through HTTP configuration refresh', async () => {
    const f = fixture();
    const payload: ScreenContentPayload = { kind: 'sleep', assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' };
    expect((await f.build(payload)).lastContent).toBe(payload);
  });

  it('keeps emergency livestream sound in the resolved payload', async () => {
    const f = fixture();
    const payload: ScreenContentPayload = { kind: 'livestream', url: 'https://example.com/emergency.mp4', withSound: true, assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' };
    const config = await f.build(payload);
    expect(config.activeLivestreamUrl).toBe(payload.url);
    expect(config.lastContent).toBe(payload);
  });

  it('does not resurrect an unavailable ordinary design from a stale resolver snapshot', async () => {
    const f = fixture(); f.screen.emergencyOverrideAlertId = 'different-alert';
    const config = await f.build({ kind: 'design', design: canvas, designId: 'moderated-design', designName: 'Hidden', assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' });
    expect(config.activeDesign).toBeNull(); expect(config.lastContent).toBeUndefined();
    expect(f.designRepo.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'moderated-design', organizationId: 'org-1' }) }));
  });

  it('does not duplicate a complete ordinary playlist in the payload', async () => {
    const f = fixture();
    const payload: ScreenContentPayload = { kind: 'playlist', playlist: { id: 'playlist-1', name: 'Loop', defaults: { itemDurationSeconds: 10, transition: { type: TransitionType.NONE, durationMs: 0 } }, items: [] }, playlistId: 'playlist-1', playlistName: 'Loop', assignedAt: '2026-11-04T00:00:00Z', reason: 'assigned' };
    const config = await f.build(payload);
    expect(config.activePlaylist).toBe(payload.playlist); expect(config.lastContent).toBeUndefined();
  });
});
