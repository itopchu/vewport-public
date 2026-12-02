import { type ExecutionContext, type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Request } from 'express';
import { AGENT_OPERATION_REQUIRED, AGENT_PUBLICATION_REVIEW_REQUIRED, OrgRole, ScreenBulkAction, SystemRole } from '@vewport/shared-types';
import { DualAuthGuard } from '../../../common/guards/dual-auth.guard';
import { LimitsGuard } from '../../../common/guards/limits.guard';
import { TenantGuard } from '../../../common/guards/tenant.guard';
import { DesignsService } from '../../designs/designs.service';
import { MediaService } from '../../media/media.service';
import { Membership } from '../../organizations/entities/membership.entity';
import { SchedulesService } from '../../schedules/schedules.service';
import { ScreenSnapshotsService } from '../../screen-snapshots/screen-snapshots.service';
import { Screen } from '../../screens/entities/screen.entity';
import { ScreensController } from '../../screens/screens.controller';
import { ScreensService } from '../../screens/screens.service';
import { AgentController } from '../agent.controller';

const SCREEN_ID = '00000000-0000-4000-8000-000000000001';
const CONTENT_ID = '00000000-0000-4000-8000-000000000002';
const ORG_ID = '00000000-0000-4000-8000-000000000003';
const USER_ID = '00000000-0000-4000-8000-000000000004';

/** Real controllers, routing, RolesGuard, ScopesGuard, review guard and DTO pipes.
 * Authentication/tenant resolution and service I/O are explicitly synthetic. */
describe('legacy publication fence through Nest routing', () => {
  let app: INestApplication;
  let baseUrl: string;
  const screen = Object.assign(new Screen(), { id: SCREEN_ID, organizationId: ORG_ID, name: 'Lobby', slug: 'lobby',
    status: 'offline', currentPlaylistId: null, tokenHash: null, createdAt: new Date(0), updatedAt: new Date(0) });
  const service = {
    update: jest.fn(async () => screen),
    assignPlaylist: jest.fn(async () => screen),
    assignGroup: jest.fn(async () => screen),
    setKioskApp: jest.fn(async () => screen),
    setEmergencyOverride: jest.fn(async () => screen),
    publishContentToScreen: jest.fn(async () => screen),
    bulkAction: jest.fn(async () => ({ succeeded: [SCREEN_ID], failed: [] })),
  };
  const mediaService = { importFromExternalUrl: jest.fn(async () => ({ id: CONTENT_ID, originalName: 'Poster', mediaType: 'image' })) };
  const syntheticPrincipal = {
    canActivate(ctx: ExecutionContext): boolean {
      const req = ctx.switchToHttp().getRequest<Request>();
      req.user = { id: USER_ID, email: 'synthetic@example.invalid', systemRole: SystemRole.USER,
        mustSetPassword: false, emailVerified: true };
      req.orgId = ORG_ID;
      req.orgRole = req.get('x-fixture-role') === 'viewer' ? OrgRole.VIEWER
        : req.get('x-fixture-role') === 'admin' ? OrgRole.ADMIN : OrgRole.OWNER;
      req.membership = Object.assign(new Membership(), { role: req.orgRole, organizationId: ORG_ID, userId: USER_ID });
      if (req.get('x-fixture-auth') !== 'jwt') {
        req.apiKeyId = 'synthetic-key-id';
        req.apiKeyScopes = (req.get('x-fixture-scopes') ?? '').split(',').filter(Boolean);
      }
      return true;
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ScreensController, AgentController],
      providers: [
        { provide: ScreensService, useValue: service },
        { provide: getRepositoryToken(Screen), useValue: {} },
        { provide: SchedulesService, useValue: {} },
        { provide: ScreenSnapshotsService, useValue: {} },
        { provide: ConfigService, useValue: { get: () => false } },
        { provide: MediaService, useValue: mediaService },
        { provide: DesignsService, useValue: {} },
      ],
    }).overrideGuard(DualAuthGuard).useValue(syntheticPrincipal)
      .overrideGuard(TenantGuard).useValue({ canActivate: () => true })
      .overrideGuard(LimitsGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication();
    app.useLogger(false);
    app.setGlobalPrefix('v1');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });
  afterAll(async () => { await app?.close(); });
  beforeEach(() => { jest.clearAllMocks(); });

  async function send(method: string, path: string, body: unknown,
    options: { jwt?: boolean; scopes?: string; role?: string } = {}): Promise<{ status: number; body: unknown }> {
    const response = await fetch(baseUrl + '/v1' + path, { method,
      headers: { 'content-type': 'application/json', 'x-fixture-auth': options.jwt ? 'jwt' : 'key',
        'x-fixture-scopes': options.scopes ?? 'screens:write,screens:publish', 'x-fixture-role': options.role ?? 'owner' },
      body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as unknown };
  }

  const blocked: [string, string, unknown][] = [
    ['POST', `/agent/screens/${SCREEN_ID}/publish`, { designId: CONTENT_ID }],
    ['PUT', `/screens/${SCREEN_ID}/playlist`, { playlistId: CONTENT_ID }],
    ['PUT', `/screens/${SCREEN_ID}/playlist`, { playlistId: null }],
    ['POST', `/screens/${SCREEN_ID}/group`, { groupId: CONTENT_ID }],
    ['PUT', `/screens/${SCREEN_ID}/kiosk-app`, { kioskAppId: CONTENT_ID }],
    ['PUT', `/screens/${SCREEN_ID}/emergency-override`, { url: null }],
    ['POST', '/screens/bulk', { ids: [SCREEN_ID], action: ScreenBulkAction.ASSIGN_PLAYLIST, playlistId: CONTENT_ID }],
    ['POST', '/screens/bulk', { ids: [SCREEN_ID], action: ScreenBulkAction.ENABLE }],
    ['POST', '/screens/bulk', { ids: [SCREEN_ID], action: ScreenBulkAction.DISABLE }],
    ['PATCH', `/screens/${SCREEN_ID}`, { enabled: false }],
    ['PATCH', `/screens/${SCREEN_ID}`, { resolutionW: 1080, resolutionH: 1920 }],
    ['PATCH', `/screens/${SCREEN_ID}`, { metadata: { nowPlaying: { title: 'forged' } } }],
    ['PATCH', `/screens/${SCREEN_ID}`, { name: 'Mixed', forceFullscreen: true }],
  ];
  it.each(blocked)('rejects fully scoped key %s %s without service mutation (%j)', async (method, path, body) => {
    const result = await send(method, path, body);
    expect(result).toMatchObject({ status: 409, body: { code: AGENT_PUBLICATION_REVIEW_REQUIRED } });
    for (const mutation of Object.values(service)) expect(mutation).not.toHaveBeenCalled();
  });

  it.each(['', 'screens:write'])('checks narrow publication scope before the review fence (%s)', async scopes => {
    const result = await send('PUT', `/screens/${SCREEN_ID}/playlist`, { playlistId: CONTENT_ID }, { scopes });
    expect(result.status).toBe(403);
    expect(service.assignPlaylist).not.toHaveBeenCalled();
  });
  it('closes the bulk-assignment bypass even with only screens:write', async () => {
    expect((await send('POST', '/screens/bulk', { ids: [SCREEN_ID], action: ScreenBulkAction.ASSIGN_PLAYLIST,
      playlistId: CONTENT_ID }, { scopes: 'screens:write' })).status).toBe(409);
    expect(service.bulkAction).not.toHaveBeenCalled();
  });
  it('retains role rejection before any service mutation', async () => {
    expect((await send('PATCH', `/screens/${SCREEN_ID}`, { name: 'Lobby' }, { role: 'viewer' })).status).toBe(403);
    expect(service.update).not.toHaveBeenCalled();
  });
  it('retains safe metadata writes and requires their write scope', async () => {
    expect((await send('PATCH', `/screens/${SCREEN_ID}`, { name: 'Lobby' }, { scopes: '' })).status).toBe(403);
    expect((await send('PATCH', `/screens/${SCREEN_ID}`, { name: 'Lobby' }, { scopes: 'screens:write' })).status).toBe(200);
    expect(service.update).toHaveBeenCalledTimes(1);
    expect(service.update.mock.calls[0]?.slice(0, 3)).toEqual([ORG_ID, SCREEN_ID, { name: 'Lobby' }]);
  });
  it('retains the OWNER-only pairing/PIN field gate', async () => {
    expect((await send('PATCH', `/screens/${SCREEN_ID}`, { pairingLocked: true }, { role: 'admin' })).status).toBe(403);
    expect(service.update).not.toHaveBeenCalled();
    expect((await send('PATCH', `/screens/${SCREEN_ID}`, { pairingLocked: true })).status).toBe(200);
  });
  it('retains bulk force-refresh with a write scope and DTO validation', async () => {
    expect((await send('POST', '/screens/bulk', { ids: [SCREEN_ID], action: ScreenBulkAction.FORCE_REFRESH })).status).toBe(200);
    expect(service.bulkAction).toHaveBeenCalledTimes(1);
    expect((await send('POST', '/screens/bulk', { ids: ['invalid'], action: ScreenBulkAction.FORCE_REFRESH })).status).toBe(400);
    expect(service.bulkAction).toHaveBeenCalledTimes(1);
  });
  it.each(blocked.filter(([, path]) => !path.endsWith('/kiosk-app')))(
    'retains manual JWT %s %s through the actual controller and DTO path (%j)', async (method, path, body) => {
      expect((await send(method, path, body, { jwt: true, scopes: '' })).status).toBe(200);
    },
  );
  it('retains the parked kiosk gate for native JWT callers', async () => {
    expect((await send('PUT', `/screens/${SCREEN_ID}/kiosk-app`, { kioskAppId: CONTENT_ID }, { jwt: true })).status).toBe(404);
    expect(service.setKioskApp).not.toHaveBeenCalled();
  });
  it('refuses the known live shared-media upsert for API keys before any import I/O', async () => {
    const body = { url: 'https://example.invalid/poster.png' };
    expect(await send('POST', '/agent/media/from-url', body, { scopes: 'media:write' }))
      .toMatchObject({ status: 409, body: { code: AGENT_OPERATION_REQUIRED } });
    expect(mediaService.importFromExternalUrl).not.toHaveBeenCalled();
    expect((await send('POST', '/agent/media/from-url', body, { scopes: '' })).status).toBe(403);
    expect(mediaService.importFromExternalUrl).not.toHaveBeenCalled();
    expect((await send('POST', '/agent/media/from-url', body, { jwt: true })).status).toBe(201);
    expect(mediaService.importFromExternalUrl).toHaveBeenCalledTimes(1);
  });
});
