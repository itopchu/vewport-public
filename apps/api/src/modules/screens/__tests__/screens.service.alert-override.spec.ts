import {
  AlertContentKind,
  AlertScope,
  AlertSource,
  AlertStatus,
  ScreenOrientation,
  ScreenStatus,
} from '@vewport/shared-types';
import type { DesignData } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import { Screen } from '../entities/screen.entity';
import { ScreensService } from '../screens.service';
import { AlertBroadcast } from '../../alerts/entities/alert-broadcast.entity';
import { BadRequestException } from '@nestjs/common';
import { lookup } from 'node:dns/promises';

// R-001: setEmergencyOverride now runs the second-line DNS-rebind SSRF guard
// (assertHostResolvesPublic). Mock node:dns/promises so the guard is hermetic.
jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));

/**
 * P2 — the resolver's priority-0 alert-override branch.
 *
 * Proves the org-broadcast path resolves to the SAME renderer inputs the live
 * player already draws: a DESIGN alert (template / message) → a `design`
 * payload carrying the baked `DesignData`; a URL alert → a `livestream` payload.
 * That is the designer↔player parity guarantee — no new player branch. Also
 * proves a pointer to a non-active / missing alert falls through cleanly.
 */
describe('ScreensService — emergency alert override (P2)', () => {
  const ORG_ID = 'org-1';
  const SCREEN_ID = '11111111-1111-4111-8111-111111111111';
  const ALERT_ID = '99999999-9999-4999-8999-999999999999';

  function bakedDesign(): DesignData {
    return {
      version: 1,
      width: 1920,
      height: 1080,
      backgroundColor: '#7F1D1D',
      canvasJSON: {
        version: '6.0.0',
        background: '#7F1D1D',
        backgroundColor: '#7F1D1D',
        objects: [],
      },
      layerConfig: [],
      animationConfig: {},
      metadata: { lastModified: '2026-06-10T00:00:00.000Z', engineVersion: '0.1.0' },
    };
  }

  function buildScreen(overrides: Partial<Screen> = {}): Screen {
    const s = new Screen();
    s.id = SCREEN_ID;
    s.organizationId = ORG_ID;
    s.name = 'Lobby';
    s.slug = 'lobby';
    s.orientation = ScreenOrientation.LANDSCAPE;
    s.resolutionW = 1920;
    s.resolutionH = 1080;
    s.status = ScreenStatus.ONLINE;
    s.enabled = true;
    s.tokenHash = null;
    s.tokenIssuedAt = null;
    s.lastSeenAt = null;
    s.lastIp = null;
    s.userAgent = null;
    s.currentGroupId = null;
    s.currentPlaylistId = null;
    s.emergencyOverrideUrl = null;
    s.emergencyOverrideAlertId = null;
    s.metadata = {};
    s.createdAt = new Date('2026-06-10T00:00:00.000Z');
    s.updatedAt = new Date('2026-06-10T00:00:00.000Z');
    return Object.assign(s, overrides);
  }

  function buildAlert(overrides: Partial<AlertBroadcast> = {}): AlertBroadcast {
    const a = new AlertBroadcast();
    a.id = ALERT_ID;
    a.organizationId = ORG_ID;
    a.scope = AlertScope.ALL;
    a.status = AlertStatus.ACTIVE;
    a.source = AlertSource.MANUAL;
    a.contentKind = AlertContentKind.DESIGN;
    a.contentDesign = bakedDesign();
    a.contentUrl = null;
    a.contentMediaUrl = null;
    a.contentWithSound = false;
    a.contentLabel = 'Custom message';
    a.severity = null;
    a.message = 'Evacuate now';
    a.sourceTemplateId = null;
    a.targetGroupIds = null;
    a.targetScreenIds = null;
    a.screenCount = 1;
    a.durationSec = 300;
    a.autoRestore = true;
    a.expiryJobId = null;
    a.startedAt = new Date('2026-06-10T00:00:00.000Z');
    a.expiresAt = null;
    a.clearedAt = null;
    a.createdByUserId = null;
    a.createdByLabel = null;
    a.createdAt = new Date('2026-06-10T00:00:00.000Z');
    a.updatedAt = new Date('2026-06-10T00:00:00.000Z');
    return Object.assign(a, overrides);
  }

  function makeSvc(screen: Screen, alert: AlertBroadcast | null): ScreensService {
    const screenRepo = {
      findOne: jest.fn(async () => screen),
    };
    const alertRepo = {
      findOne: jest.fn(async () => alert),
    };
    const config = { get: jest.fn(() => false) };
    // Minimal schedule mocks so a fall-through (alert no longer active) can
    // traverse the schedule arm to a clean null instead of crashing.
    const schedulesLookup = {
      findCandidatesForScreen: jest.fn(async () => [] as unknown[]),
    };
    const scheduleResolver = {
      resolveActive: jest.fn(() => ({ winning: null, nextBoundaryAt: null })),
    };
    return new ScreensService(
      screenRepo as unknown as Repository<Screen>,
      {} as never, // videoWallRepo
      {} as never, // organizations
      {} as never, // sites
      {} as never, // pairing
      {} as never, // gateway
      {} as never, // playlistsLookup
      schedulesLookup as never, // schedulesLookup
      scheduleResolver as never, // scheduleResolver
      {} as never, // scheduleTicker
      {} as never, // auditLog
      {} as never, // playerConfigBuilder
      {} as never, // recorderTokens
      {} as never, // previewRecordings
      {} as never, // storageUsage
      {} as never, // screenRecordingQueue
      config as never, // config
      alertRepo as unknown as Repository<AlertBroadcast>,
    );
  }

  it('resolves a DESIGN alert to a design payload carrying the baked DesignData', async () => {
    const design = bakedDesign();
    const screen = buildScreen({ emergencyOverrideAlertId: ALERT_ID });
    const alert = buildAlert({ contentDesign: design });
    const svc = makeSvc(screen, alert);

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(payload).not.toBeNull();
    expect(payload?.kind).toBe('design');
    if (payload?.kind === 'design') {
      // Parity: the player receives the EXACT baked DesignData, rendered by the
      // same shared renderer that draws every design.
      expect(payload.design).toEqual(design);
      // designId is the stable alert id so the schedule ticker treats a
      // persistent alert as unchanged (no re-emit churn).
      expect(payload.designId).toBe(ALERT_ID);
      expect(payload.designName).toBe('Custom message');
    }
  });

  it('resolves a URL alert to a livestream payload', async () => {
    const screen = buildScreen({ emergencyOverrideAlertId: ALERT_ID });
    const alert = buildAlert({
      contentKind: AlertContentKind.URL,
      contentDesign: null,
      contentUrl: 'https://alerts.example.com/evac',
      contentLabel: 'alerts.example.com',
    });
    const svc = makeSvc(screen, alert);

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(payload?.kind).toBe('livestream');
    if (payload?.kind === 'livestream') {
      expect(payload.url).toBe('https://alerts.example.com/evac');
    }
  });

  it('resolves a MEDIA alert to a livestream payload carrying withSound', async () => {
    const screen = buildScreen({ emergencyOverrideAlertId: ALERT_ID });
    const alert = buildAlert({
      contentKind: AlertContentKind.MEDIA,
      contentDesign: null,
      contentUrl: null,
      contentMediaUrl: 'https://cdn.example.com/evac.m3u8',
      contentWithSound: true,
      contentLabel: 'cdn.example.com',
    });
    const svc = makeSvc(screen, alert);

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(payload?.kind).toBe('livestream');
    if (payload?.kind === 'livestream') {
      // The emergency video URL is delivered on the same `livestream` arm as a
      // URL alert, but carries `withSound` so the player can play it unmuted.
      expect(payload.url).toBe('https://cdn.example.com/evac.m3u8');
      expect(payload.withSound).toBe(true);
    }
  });

  it('a URL alert resolves with no withSound (stays muted)', async () => {
    const screen = buildScreen({ emergencyOverrideAlertId: ALERT_ID });
    const alert = buildAlert({
      contentKind: AlertContentKind.URL,
      contentDesign: null,
      contentUrl: 'https://alerts.example.com/evac',
      contentLabel: 'alerts.example.com',
    });
    const svc = makeSvc(screen, alert);

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(payload?.kind).toBe('livestream');
    if (payload?.kind === 'livestream') {
      // URL alerts never carry sound — the field is absent/undefined.
      expect(payload.withSound).toBeUndefined();
    }
  });

  it('falls through when the alert is no longer ACTIVE (cleared)', async () => {
    const screen = buildScreen({ emergencyOverrideAlertId: ALERT_ID });
    const alert = buildAlert({ status: AlertStatus.CLEARED });
    const svc = makeSvc(screen, alert);

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    // No legacy url, no playlist → nothing resolves.
    expect(payload).toBeNull();
  });

  it('falls through to the legacy per-screen URL override when the alert was deleted', async () => {
    const screen = buildScreen({
      emergencyOverrideAlertId: ALERT_ID,
      emergencyOverrideUrl: 'https://panic.example.com',
    });
    const svc = makeSvc(screen, null); // alertRepo returns null (deleted)

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(payload?.kind).toBe('livestream');
    if (payload?.kind === 'livestream') {
      expect(payload.url).toBe('https://panic.example.com');
    }
  });

  it('a disabled screen renders sleep even under an alert (blackout wins)', async () => {
    const screen = buildScreen({
      enabled: false,
      emergencyOverrideAlertId: ALERT_ID,
    });
    const svc = makeSvc(screen, buildAlert());

    const { payload } = await svc.resolveActiveContentForScreen(ORG_ID, SCREEN_ID);

    expect(payload?.kind).toBe('sleep');
  });

  describe('setEmergencyOverride SSRF guard (R-001)', () => {
    // setEmergencyOverride → findOne() reads via a query builder (not
    // screenRepo.findOne, unlike the resolver makeSvc above), so stub the
    // builder chain to return the screen. The reject path throws inside the
    // SSRF guard, before save/hydrate/gateway, so those deps stay unstubbed.
    function makeOverrideSvc(screen: Screen): ScreensService {
      const qb = {
        leftJoin: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getRawAndEntities: jest.fn(async () => ({
          entities: [screen],
          raw: [{ s_currentPlaylistName: null }],
        })),
      };
      const screenRepo = { createQueryBuilder: jest.fn(() => qb) };
      const config = { get: jest.fn(() => false) };
      return new ScreensService(
        screenRepo as unknown as Repository<Screen>,
        {} as never, // videoWallRepo
        {} as never, // organizations
        {} as never, // sites
        {} as never, // pairing
        {} as never, // gateway
        {} as never, // playlistsLookup
        {} as never, // schedulesLookup
        {} as never, // scheduleResolver
        {} as never, // scheduleTicker
        {} as never, // auditLog
        {} as never, // playerConfigBuilder
        {} as never, // recorderTokens
        {} as never, // previewRecordings
        {} as never, // storageUsage
        {} as never, // screenRecordingQueue
        config as never, // config
        {} as never, // alertRepo
      );
    }

    it('rejects a hostname that DNS-rebinds to a private address', async () => {
      // Passes the static isPublicUrl check (a normal public hostname) but
      // resolves to a link-local/metadata address — the override URL is
      // rendered full-screen in the player browser, so this must be blocked.
      (lookup as jest.Mock).mockResolvedValueOnce([
        { address: '169.254.169.254', family: 4 },
      ]);
      const svc = makeOverrideSvc(buildScreen());
      const actor = { userId: 'u1', label: 'op' } as unknown as Parameters<
        ScreensService['setEmergencyOverride']
      >[3];
      await expect(
        svc.setEmergencyOverride(
          ORG_ID,
          SCREEN_ID,
          'https://rebind.attacker.example/x',
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
