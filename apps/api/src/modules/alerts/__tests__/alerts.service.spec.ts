import { BadRequestException } from '@nestjs/common';
import {
  AlertContentKind,
  AlertScope,
  AlertSeverity,
  AlertSource,
  AlertStatus,
} from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { AlertsService, type AlertActor } from '../alerts.service';
import { AlertBroadcast } from '../entities/alert-broadcast.entity';
import type { ScreensService } from '../../screens/screens.service';
import type { ScreenGroupsService } from '../../screen-groups/screen-groups.service';
import type { TemplatesService } from '../../templates/templates.service';
import type { AuditLogService } from '../../audit-log/audit-log.service';
import {
  ALERTS_CHANGED_CHANNEL,
} from '../../../redis/redis.constants';
import { alertExpiryJobId } from '../alerts.constants';
import { lookup } from 'node:dns/promises';

// R-001: bakeContent now runs the second-line DNS-rebind SSRF guard
// (assertHostResolvesPublic) on a URL alert. Mock node:dns/promises so URL
// tests are hermetic — the default resolves to a public address; the
// DNS-rebind test overrides it per-case.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]),
}));

describe('AlertsService (P2)', () => {
  // broadcast() now asserts a real UUID (CAP env typo guard), so the fixture
  // must be one.
  const ORG = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const ACTOR: AlertActor = { userId: 'user-1', label: 'op@example.com' };
  const S1 = '11111111-1111-4111-8111-111111111111';
  const S2 = '22222222-2222-4222-8222-222222222222';

  interface Mocks {
    svc: AlertsService;
    alertRepo: {
      create: jest.Mock;
      save: jest.Mock;
      update: jest.Mock;
      find: jest.Mock;
      findOne: jest.Mock;
    };
    screens: {
      setAlertOverride: jest.Mock;
      clearAlertPointersForAlert: jest.Mock;
      listBroadcastTargetScreenIds: jest.Mock;
      filterScreenIdsInOrg: jest.Mock;
      countScreensUnderAlert: jest.Mock;
    };
    screenGroups: { findOne: jest.Mock };
    templates: { findOne: jest.Mock };
    audit: { record: jest.Mock };
    queue: { add: jest.Mock; remove: jest.Mock };
    publish: jest.Mock;
  }

  function setup(allScreens: string[] = [S1, S2]): Mocks {
    let nextId = 0;
    const alertRepo = {
      create: jest.fn((obj: Partial<AlertBroadcast>) => obj as AlertBroadcast),
      save: jest.fn(async (obj: AlertBroadcast) => {
        if (!obj.id) obj.id = 'alert-' + String(++nextId);
        return obj;
      }),
      update: jest.fn(async () => ({ affected: 1 })),
      find: jest.fn(async () => [] as AlertBroadcast[]),
      findOne: jest.fn(async () => null),
    };
    const screens = {
      setAlertOverride: jest.fn(async () => true),
      clearAlertPointersForAlert: jest.fn(async () => allScreens.length),
      listBroadcastTargetScreenIds: jest.fn(async () => allScreens),
      filterScreenIdsInOrg: jest.fn(async (_o: string, ids: string[]) => ids),
      countScreensUnderAlert: jest.fn(async () => allScreens.length),
    };
    const screenGroups = {
      findOne: jest.fn(async (_o: string, gid: string) => ({
        group: { id: gid },
        screenIds: [S1],
      })),
    };
    const templates = {
      findOne: jest.fn(async (_o: string, id: string) => ({
        id,
        name: 'Evacuate Now',
        canvasData: { version: 1, width: 1920, height: 1080, backgroundColor: '#7F1D1D', canvasJSON: {}, layerConfig: [], animationConfig: {}, metadata: { lastModified: '', engineVersion: '0.1.0' } },
      })),
    };
    const audit = { record: jest.fn(async () => true) };
    const queue = { add: jest.fn(async () => undefined), remove: jest.fn(async () => undefined) };
    // 4.1 — the alerts:changed realtime nudge publishes on the Redis bridge
    // channel (media:status pattern); the dashboard gateway forwards it.
    const publish = jest.fn(async () => 0);

    const svc = new AlertsService(
      alertRepo as unknown as Repository<AlertBroadcast>,
      screens as unknown as ScreensService,
      screenGroups as unknown as ScreenGroupsService,
      templates as unknown as TemplatesService,
      audit as unknown as AuditLogService,
      queue as unknown as Queue,
      { publish } as unknown as Redis,
    );
    return { svc, alertRepo, screens, screenGroups, templates, audit, queue, publish };
  }

  describe('broadcast', () => {
    it('refuses a missing or non-UUID orgId before any DB work (CAP env typo guard)', async () => {
      const m = setup([S1]);
      const dto = { scope: AlertScope.ALL, message: 'X', durationSec: 60 };
      await expect(m.svc.broadcast('', dto, ACTOR)).rejects.toMatchObject({
        message: expect.stringContaining('valid organization id'),
      });
      await expect(m.svc.broadcast('not-a-uuid', dto, ACTOR)).rejects.toMatchObject({
        message: expect.stringContaining('valid organization id'),
      });
      expect(m.alertRepo.save).not.toHaveBeenCalled();
      expect(m.screens.setAlertOverride).not.toHaveBeenCalled();
    });

    it('bakes a message into a DESIGN alert and fans out to every screen (scope ALL)', async () => {
      const m = setup([S1, S2]);
      const summary = await m.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, message: 'Evacuate now', severity: AlertSeverity.CRITICAL, durationSec: 300 },
        ACTOR,
      );

      const saved = m.alertRepo.save.mock.calls[0][0] as AlertBroadcast;
      expect(saved.contentKind).toBe(AlertContentKind.DESIGN);
      expect(saved.contentDesign).not.toBeNull();
      expect(saved.contentUrl).toBeNull();
      expect(saved.severity).toBe(AlertSeverity.CRITICAL);
      expect(saved.message).toBe('Evacuate now');
      expect(saved.source).toBe(AlertSource.MANUAL);
      expect(saved.screenCount).toBe(2);

      // Override set on each targeted screen (REUSE of the priority-0 primitive).
      expect(m.screens.setAlertOverride).toHaveBeenCalledTimes(2);
      expect(summary.screenCount).toBe(2);
      expect(summary.status).toBe(AlertStatus.ACTIVE);
    });

    it('schedules the auto-restore delayed job with the deterministic job id', async () => {
      const m = setup([S1]);
      await m.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, message: 'X', durationSec: 120, autoRestore: true },
        ACTOR,
      );
      expect(m.queue.add).toHaveBeenCalledTimes(1);
      const [, data, opts] = m.queue.add.mock.calls[0];
      expect(data).toMatchObject({ orgId: ORG });
      expect(opts.delay).toBe(120 * 1000);
      expect(typeof data.alertId).toBe('string');
      expect(opts.jobId).toBe(alertExpiryJobId(data.alertId));
    });

    it('rolls back persisted state when screen fan-out fails', async () => {
      const m = setup([S1, S2]);
      m.screens.setAlertOverride.mockRejectedValueOnce(new Error('db unavailable'));

      await expect(
        m.svc.broadcast(
          ORG,
          { scope: AlertScope.ALL, message: 'X', durationSec: 120, autoRestore: true },
          ACTOR,
        ),
      ).rejects.toMatchObject({ status: 500 });

      expect(m.screens.clearAlertPointersForAlert).toHaveBeenCalledWith(ORG, 'alert-1');
      expect(m.queue.add).not.toHaveBeenCalled();
      const savedAlerts = m.alertRepo.save.mock.calls.map(([alert]) => alert as AlertBroadcast);
      expect(savedAlerts.at(-1)).toMatchObject({
        id: 'alert-1',
        status: AlertStatus.CLEARED,
        expiryJobId: null,
      });
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('rolls back the takeover when auto-restore cannot be scheduled', async () => {
      const m = setup([S1]);
      m.queue.add.mockRejectedValueOnce(new Error('redis unavailable'));

      await expect(
        m.svc.broadcast(
          ORG,
          { scope: AlertScope.ALL, message: 'X', durationSec: 120, autoRestore: true },
          ACTOR,
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(m.screens.clearAlertPointersForAlert).toHaveBeenCalledWith(ORG, 'alert-1');
      expect(m.queue.remove).toHaveBeenCalledWith(alertExpiryJobId('alert-1'));
      const savedAlerts = m.alertRepo.save.mock.calls.map(([alert]) => alert as AlertBroadcast);
      expect(savedAlerts.at(-1)).toMatchObject({
        id: 'alert-1',
        status: AlertStatus.CLEARED,
      });
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('does NOT schedule a job when autoRestore is off', async () => {
      const m = setup([S1]);
      await m.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, message: 'X', durationSec: 120, autoRestore: false },
        ACTOR,
      );
      expect(m.queue.add).not.toHaveBeenCalled();
    });

    it('bakes a template alert from the chosen template canvas', async () => {
      const m = setup([S1]);
      await m.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, templateId: 'tpl-1', durationSec: 300 },
        ACTOR,
      );
      const saved = m.alertRepo.save.mock.calls[0][0] as AlertBroadcast;
      expect(saved.contentKind).toBe(AlertContentKind.DESIGN);
      expect(saved.contentLabel).toBe('Evacuate Now');
      expect(saved.sourceTemplateId).toBe('tpl-1');
    });

    it('accepts a public URL alert (livestream) and rejects a private one (SSRF)', async () => {
      const ok = setup([S1]);
      await ok.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, url: 'https://alerts.example.com/evac', durationSec: 300 },
        ACTOR,
      );
      const saved = ok.alertRepo.save.mock.calls[0][0] as AlertBroadcast;
      expect(saved.contentKind).toBe(AlertContentKind.URL);
      expect(saved.contentUrl).toBe('https://alerts.example.com/evac');

      const bad = setup([S1]);
      await expect(
        bad.svc.broadcast(
          ORG,
          { scope: AlertScope.ALL, url: 'http://127.0.0.1/x', durationSec: 300 },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts a public MEDIA alert with sound and bakes contentMediaUrl/withSound', async () => {
      const ok = setup([S1]);
      await ok.svc.broadcast(
        ORG,
        {
          scope: AlertScope.ALL,
          mediaUrl: 'https://cdn.example.com/evac.m3u8',
          withSound: true,
          durationSec: 300,
        },
        ACTOR,
      );
      const saved = ok.alertRepo.save.mock.calls[0][0] as AlertBroadcast;
      expect(saved.contentKind).toBe(AlertContentKind.MEDIA);
      expect(saved.contentMediaUrl).toBe('https://cdn.example.com/evac.m3u8');
      expect(saved.contentWithSound).toBe(true);
      // A media alert carries neither a baked design nor a plain URL.
      expect(saved.contentDesign).toBeNull();
      expect(saved.contentUrl).toBeNull();
    });

    it('defaults a MEDIA alert to silent (withSound false) and rejects a private host (SSRF)', async () => {
      const ok = setup([S1]);
      await ok.svc.broadcast(
        ORG,
        {
          scope: AlertScope.ALL,
          mediaUrl: 'https://cdn.example.com/evac.mp4',
          durationSec: 300,
        },
        ACTOR,
      );
      const saved = ok.alertRepo.save.mock.calls[0][0] as AlertBroadcast;
      expect(saved.contentKind).toBe(AlertContentKind.MEDIA);
      expect(saved.contentWithSound).toBe(false);

      const bad = setup([S1]);
      await expect(
        bad.svc.broadcast(
          ORG,
          { scope: AlertScope.ALL, mediaUrl: 'http://127.0.0.1/x.m3u8', durationSec: 300 },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a URL whose hostname DNS-rebinds to a private address (R-001)', async () => {
      const m = setup([S1]);
      // A normal-looking public hostname that passes the static isPublicUrl
      // check but RESOLVES to a cloud-metadata / link-local address — the
      // DNS-rebind vector the second-line guard closes (the static 127.0.0.1
      // case above is caught earlier, by isPublicUrl).
      (lookup as jest.Mock).mockResolvedValueOnce([
        { address: '169.254.169.254', family: 4 },
      ]);
      await expect(
        m.svc.broadcast(
          ORG,
          { scope: AlertScope.ALL, url: 'https://metadata.attacker.example/x', durationSec: 300 },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      // Threw inside bakeContent, before any persistence or fan-out.
      expect(m.alertRepo.save).not.toHaveBeenCalled();
      expect(m.screens.setAlertOverride).not.toHaveBeenCalled();
    });

    it('rejects when not exactly one content is supplied', async () => {
      const none = setup([S1]);
      await expect(
        none.svc.broadcast(ORG, { scope: AlertScope.ALL, durationSec: 300 }, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);

      const two = setup([S1]);
      await expect(
        two.svc.broadcast(
          ORG,
          { scope: AlertScope.ALL, message: 'a', url: 'https://e.com', durationSec: 300 },
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects when the scope resolves to zero screens', async () => {
      const m = setup([]); // no screens in org
      await expect(
        m.svc.broadcast(ORG, { scope: AlertScope.ALL, message: 'a', durationSec: 300 }, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(m.screens.setAlertOverride).not.toHaveBeenCalled();
    });

    it('resolves a GROUPS scope to the union of group members', async () => {
      const m = setup([S1, S2]);
      await m.svc.broadcast(
        ORG,
        { scope: AlertScope.GROUPS, target: ['g1', 'g2'], message: 'a', durationSec: 300 },
        ACTOR,
      );
      expect(m.screenGroups.findOne).toHaveBeenCalledTimes(2);
      // Both groups resolve to [S1] → union is a single screen, set once.
      expect(m.screens.setAlertOverride).toHaveBeenCalledTimes(1);
    });
  });

  describe('clear / expire', () => {
    it('clears an active alert: restores screens, cancels the job, marks cleared', async () => {
      const m = setup([S1, S2]);
      const active = { id: 'alert-x', organizationId: ORG, status: AlertStatus.ACTIVE, expiryJobId: alertExpiryJobId('alert-x'), contentLabel: 'X', startedAt: new Date(), expiresAt: null, clearedAt: null } as AlertBroadcast;
      m.alertRepo.findOne.mockResolvedValueOnce(active);
      m.alertRepo.save.mockImplementationOnce(async (a: AlertBroadcast) => a);

      await m.svc.clear(ORG, 'alert-x', ACTOR);

      expect(m.screens.clearAlertPointersForAlert).toHaveBeenCalledWith(ORG, 'alert-x');
      expect(m.queue.remove).toHaveBeenCalledWith(alertExpiryJobId('alert-x'));
      expect(active.status).toBe(AlertStatus.CLEARED);
      expect(active.clearedAt).toBeInstanceOf(Date);
    });

    it('is idempotent for an already-cleared alert', async () => {
      const m = setup([S1]);
      m.alertRepo.findOne.mockResolvedValueOnce({ id: 'a', organizationId: ORG, status: AlertStatus.CLEARED, contentLabel: 'X', startedAt: new Date(), expiresAt: null, clearedAt: new Date() } as AlertBroadcast);
      await m.svc.clear(ORG, 'a', ACTOR);
      expect(m.screens.clearAlertPointersForAlert).not.toHaveBeenCalled();
    });

    it('expire() clears with EXPIRED status', async () => {
      const m = setup([S1]);
      const active = { id: 'a', organizationId: ORG, status: AlertStatus.ACTIVE, expiryJobId: null, contentLabel: 'X', startedAt: new Date(), expiresAt: null, clearedAt: null } as AlertBroadcast;
      m.alertRepo.findOne.mockResolvedValueOnce(active);
      await m.svc.expire(ORG, 'a');
      expect(active.status).toBe(AlertStatus.EXPIRED);
    });
  });

  describe('alerts:changed realtime nudge (4.1)', () => {
    function activeAlert(id: string): AlertBroadcast {
      return {
        id,
        organizationId: ORG,
        status: AlertStatus.ACTIVE,
        expiryJobId: null,
        contentLabel: 'X',
        startedAt: new Date(),
        expiresAt: null,
        clearedAt: null,
      } as AlertBroadcast;
    }

    it('publishes on the bridge channel after a broadcast', async () => {
      const m = setup([S1]);
      await m.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, message: 'X', durationSec: 60 },
        ACTOR,
      );
      expect(m.publish).toHaveBeenCalledTimes(1);
      const [channel, raw] = m.publish.mock.calls[0] as [string, string];
      expect(channel).toBe(ALERTS_CHANGED_CHANNEL);
      expect(JSON.parse(raw)).toEqual({ orgId: ORG });
    });

    it('publishes after a manual clear and after expire() (each lifecycle exit)', async () => {
      const m = setup([S1]);
      m.alertRepo.findOne.mockResolvedValueOnce(activeAlert('alert-x'));
      m.alertRepo.save.mockImplementationOnce(async (a: AlertBroadcast) => a);
      await m.svc.clear(ORG, 'alert-x', ACTOR);
      expect(m.publish).toHaveBeenCalledTimes(1);

      m.alertRepo.findOne.mockResolvedValueOnce(activeAlert('alert-y'));
      m.alertRepo.save.mockImplementationOnce(async (a: AlertBroadcast) => a);
      await m.svc.expire(ORG, 'alert-y');
      expect(m.publish).toHaveBeenCalledTimes(2);
      expect(
        (m.publish.mock.calls as Array<[string, string]>).every(
          ([channel]) => channel === ALERTS_CHANGED_CHANNEL,
        ),
      ).toBe(true);
    });

    it('does NOT publish on the idempotent no-op clear (nothing mutated)', async () => {
      const m = setup([S1]);
      m.alertRepo.findOne.mockResolvedValueOnce({
        ...activeAlert('a'),
        status: AlertStatus.CLEARED,
        clearedAt: new Date(),
      } as AlertBroadcast);
      await m.svc.clear(ORG, 'a', ACTOR);
      expect(m.publish).not.toHaveBeenCalled();
    });

    it('a publish failure never fails the mutation that already committed', async () => {
      const m = setup([S1]);
      m.publish.mockRejectedValueOnce(new Error('redis gone'));
      const summary = await m.svc.broadcast(
        ORG,
        { scope: AlertScope.ALL, message: 'X', durationSec: 60 },
        ACTOR,
      );
      expect(summary.status).toBe(AlertStatus.ACTIVE);
    });
  });
});
