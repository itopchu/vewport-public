import 'reflect-metadata';
import { NotFoundException, RequestMethod } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { OrgPlan, PlatformAuditAction } from '@vewport/shared-types';
import { AdminModerationController } from '../admin-moderation.controller';
import { AdminAuthGuard } from '../../admin-auth/guards/admin-auth.guard';
import { AdminProxyGuard } from '../../admin-auth/guards/admin-proxy.guard';
import { CfAccessGuard } from '../../admin-auth/guards/cf-access.guard';
import { RequireActivatedTotpGuard } from '../../admin-auth/guards/require-activated-totp.guard';
import { AdminModerationService, type ModerationActor } from '../admin-moderation.service';
import type { MediaAsset } from '../../media/entities/media-asset.entity';
import type { Design } from '../../designs/entities/design.entity';
import type { Screen } from '../../screens/entities/screen.entity';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { User } from '../../users/entities/user.entity';
import type { ScreensService } from '../../screens/screens.service';
import type { AnalyticsService } from '../../analytics/analytics.service';
import type { AuthService } from '../../auth/auth.service';
import type { UsersService } from '../../users/users.service';
import type { StripeService } from '../../billing/stripe.service';
import type { PlatformAuditService } from '../platform-audit.service';

/**
 * Workstream E — SUPER_ADMIN moderation service. Covers the contract the
 * admin console relies on: an audit row carrying the reason + actor IP on
 * every state CHANGE, the entity fan-outs that make a takedown reach open
 * dashboards / live screens, idempotent no-ops (no write, no audit), and
 * 404s for unknown ids.
 */
describe('AdminModerationService', () => {
  const ORG = 'org-1';
  const ACTOR: ModerationActor = {
    userId: 'admin-1',
    email: 'fixture-account-3@example.invalid',
    ip: '203.0.113.7',
  };

  interface Mocks {
    mediaRepo: { findOne: jest.Mock; update: jest.Mock };
    designRepo: { findOne: jest.Mock; update: jest.Mock };
    screenRepo: { findOne: jest.Mock; update: jest.Mock };
    orgRepo: { findOne: jest.Mock; update: jest.Mock };
    userRepo: { findOne: jest.Mock; update: jest.Mock };
    screens: {
      notifyEntityUpdated: jest.Mock;
      notifyDesignUpdatedViaCompositions: jest.Mock;
      pushResolvedContentToScreens: jest.Mock;
      listBroadcastTargetScreenIds: jest.Mock;
      getNowPlaying: jest.Mock;
    };
    analytics: { proofOfPlay: jest.Mock };
    auth: { revokeAllForUser: jest.Mock };
    users: { setDisabled: jest.Mock; bumpTokenVersion: jest.Mock };
    stripe: { cancelSubscription: jest.Mock };
    audit: { record: jest.Mock };
  }

  function makeMocks(): Mocks {
    return {
      mediaRepo: { findOne: jest.fn(), update: jest.fn() },
      designRepo: { findOne: jest.fn(), update: jest.fn() },
      screenRepo: { findOne: jest.fn(), update: jest.fn() },
      orgRepo: { findOne: jest.fn(), update: jest.fn() },
      userRepo: { findOne: jest.fn(), update: jest.fn() },
      screens: {
        notifyEntityUpdated: jest.fn(async () => undefined),
        notifyDesignUpdatedViaCompositions: jest.fn(async () => undefined),
        pushResolvedContentToScreens: jest.fn(async () => undefined),
        listBroadcastTargetScreenIds: jest.fn(async () => ['s-1', 's-2']),
        getNowPlaying: jest.fn(),
      },
      analytics: { proofOfPlay: jest.fn() },
      auth: { revokeAllForUser: jest.fn(async () => undefined) },
      users: {
        setDisabled: jest.fn(),
        bumpTokenVersion: jest.fn(async () => undefined),
      },
      stripe: { cancelSubscription: jest.fn(async () => undefined) },
      audit: { record: jest.fn(async () => true) },
    };
  }

  function makeService(m: Mocks): AdminModerationService {
    return new AdminModerationService(
      m.mediaRepo as unknown as Repository<MediaAsset>,
      m.designRepo as unknown as Repository<Design>,
      m.screenRepo as unknown as Repository<Screen>,
      m.orgRepo as unknown as Repository<Organization>,
      m.userRepo as unknown as Repository<User>,
      m.screens as unknown as ScreensService,
      m.analytics as unknown as AnalyticsService,
      m.auth as unknown as AuthService,
      m.users as unknown as UsersService,
      m.stripe as unknown as StripeService,
      m.audit as unknown as PlatformAuditService,
    );
  }

  describe('media', () => {
    it('disable writes the columns, audits with reason + IP, and fans out to the owning org', async () => {
      const m = makeMocks();
      m.mediaRepo.findOne.mockResolvedValue({
        id: 'm-1',
        organizationId: ORG,
        fileName: 'banner.png',
        disabledAt: null,
        disabledReason: null,
      });
      const service = makeService(m);

      const res = await service.setMediaDisabled('m-1', true, 'DMCA notice #1', ACTOR);

      expect(res.changed).toBe(true);
      expect(res.disabled).toBe(true);
      expect(res.disabledReason).toBe('DMCA notice #1');
      expect(m.mediaRepo.update).toHaveBeenCalledWith(
        { id: 'm-1' },
        expect.objectContaining({
          disabledAt: expect.any(Date),
          disabledReason: 'DMCA notice #1',
        }),
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.DISABLE_MEDIA,
          targetType: 'media',
          targetId: 'm-1',
          actorUserId: ACTOR.userId,
          actorEmail: ACTOR.email,
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            reason: 'DMCA notice #1',
            organizationId: ORG,
            targetLabel: 'banner.png',
          }),
        }),
      );
      expect(m.screens.notifyEntityUpdated).toHaveBeenCalledWith(
        ORG,
        'media',
        'm-1',
        null,
      );
    });

    it('re-disabling an already-disabled asset is a NO-OP (no write, no audit)', async () => {
      const m = makeMocks();
      const at = new Date('2026-06-10T00:00:00Z');
      m.mediaRepo.findOne.mockResolvedValue({
        id: 'm-1',
        organizationId: ORG,
        fileName: 'banner.png',
        disabledAt: at,
        disabledReason: 'original reason',
      });
      const service = makeService(m);

      const res = await service.setMediaDisabled('m-1', true, 'a different reason', ACTOR);

      expect(res.changed).toBe(false);
      expect(res.disabled).toBe(true);
      // The ORIGINAL stamp + reason survive a retry untouched.
      expect(res.disabledAt).toBe(at.toISOString());
      expect(res.disabledReason).toBe('original reason');
      expect(m.mediaRepo.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('404s an unknown media id', async () => {
      const m = makeMocks();
      m.mediaRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);
      await expect(
        service.setMediaDisabled('nope', true, 'some valid reason', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('designs', () => {
    it('enable clears the columns, audits ENABLE_DESIGN, and re-resolves screens via the compositions walk', async () => {
      const m = makeMocks();
      m.designRepo.findOne.mockResolvedValue({
        id: 'd-1',
        organizationId: ORG,
        name: 'Menu board',
        disabledAt: new Date('2026-06-10T00:00:00Z'),
        disabledReason: 'reported',
      });
      const service = makeService(m);

      const res = await service.setDesignDisabled('d-1', false, 'appeal accepted', ACTOR);

      expect(res.changed).toBe(true);
      expect(res.disabled).toBe(false);
      expect(res.disabledAt).toBeNull();
      expect(m.designRepo.update).toHaveBeenCalledWith(
        { id: 'd-1' },
        { disabledAt: null, disabledReason: null },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.ENABLE_DESIGN,
          targetType: 'design',
          metadata: expect.objectContaining({ reason: 'appeal accepted' }),
        }),
      );
      expect(m.screens.notifyDesignUpdatedViaCompositions).toHaveBeenCalledWith(
        ORG,
        'd-1',
        null,
      );
      expect(m.screens.notifyEntityUpdated).toHaveBeenCalledWith(
        ORG,
        'design',
        'd-1',
        null,
      );
    });
  });

  describe('screens', () => {
    it('disable stamps moderation columns and pushes the blackout to the live player', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue({
        id: 's-1',
        organizationId: ORG,
        name: 'Lobby',
        moderationDisabledAt: null,
        moderationDisabledReason: null,
      });
      const service = makeService(m);

      const res = await service.setScreenDisabled('s-1', true, 'displaying reported content', ACTOR);

      expect(res.changed).toBe(true);
      expect(m.screenRepo.update).toHaveBeenCalledWith(
        { id: 's-1' },
        expect.objectContaining({
          moderationDisabledAt: expect.any(Date),
          moderationDisabledReason: 'displaying reported content',
        }),
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.DISABLE_SCREEN,
          targetType: 'screen',
          ip: ACTOR.ip,
        }),
      );
      expect(m.screens.pushResolvedContentToScreens).toHaveBeenCalledWith(ORG, ['s-1']);
    });
  });

  describe('organizations', () => {
    it('suspend stamps the org, audits SUSPEND_ORG, and blacks out every broadcast-target screen', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        suspendedAt: null,
        suspendedReason: null,
      });
      const service = makeService(m);

      const res = await service.setOrgSuspended(ORG, true, 'fraudulent account', ACTOR);

      expect(res.changed).toBe(true);
      expect(res.targetType).toBe('org');
      expect(m.orgRepo.update).toHaveBeenCalledWith(
        { id: ORG },
        expect.objectContaining({
          suspendedAt: expect.any(Date),
          suspendedReason: 'fraudulent account',
        }),
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.SUSPEND_ORG,
          targetType: 'org',
          targetId: ORG,
          metadata: expect.objectContaining({
            reason: 'fraudulent account',
            targetLabel: 'Acme Signage',
          }),
        }),
      );
      expect(m.screens.listBroadcastTargetScreenIds).toHaveBeenCalledWith(ORG);
      expect(m.screens.pushResolvedContentToScreens).toHaveBeenCalledWith(ORG, ['s-1', 's-2']);
    });

    it('unsuspending a non-suspended org is a NO-OP', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        suspendedAt: null,
        suspendedReason: null,
      });
      const service = makeService(m);
      const res = await service.setOrgSuspended(ORG, false, undefined, ACTOR);
      expect(res.changed).toBe(false);
      expect(m.orgRepo.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
      expect(m.screens.pushResolvedContentToScreens).not.toHaveBeenCalled();
    });

    it('a suspension fan-out failure never fails the (already committed) suspension', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        suspendedAt: null,
        suspendedReason: null,
      });
      m.screens.listBroadcastTargetScreenIds.mockRejectedValue(new Error('boom'));
      const service = makeService(m);
      const res = await service.setOrgSuspended(ORG, true, 'fraudulent account', ACTOR);
      expect(res.changed).toBe(true);
      expect(m.audit.record).toHaveBeenCalled();
    });
  });

  describe('users — global ban', () => {
    it('disable stamps the column, bumps tokenVersion, revokes sessions, and audits DISABLE_USER', async () => {
      const m = makeMocks();
      m.userRepo.findOne.mockResolvedValue({
        id: 'u-1',
        email: 'bad@actor.test',
        disabledAt: null,
        disabledReason: null,
      });
      m.users.setDisabled.mockResolvedValue({
        id: 'u-1',
        email: 'bad@actor.test',
        disabledAt: new Date('2026-06-22T00:00:00Z'),
        disabledReason: 'spam + abuse reports',
      });
      const service = makeService(m);

      const res = await service.setUserDisabled('u-1', true, 'spam + abuse reports', ACTOR);

      expect(res.changed).toBe(true);
      expect(res.disabled).toBe(true);
      expect(res.targetType).toBe('user');
      expect(res.disabledReason).toBe('spam + abuse reports');
      expect(m.users.setDisabled).toHaveBeenCalledWith('u-1', true, 'spam + abuse reports');
      // Live sessions are kicked immediately.
      expect(m.users.bumpTokenVersion).toHaveBeenCalledWith('u-1');
      expect(m.auth.revokeAllForUser).toHaveBeenCalledWith('u-1', 'platform-ban');
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.DISABLE_USER,
          targetType: 'user',
          targetId: 'u-1',
          actorUserId: ACTOR.userId,
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            reason: 'spam + abuse reports',
            targetLabel: 'bad@actor.test',
          }),
        }),
      );
    });

    it('enable clears the ban, audits ENABLE_USER, and does NOT touch sessions', async () => {
      const m = makeMocks();
      m.userRepo.findOne.mockResolvedValue({
        id: 'u-1',
        email: 'reformed@actor.test',
        disabledAt: new Date('2026-06-22T00:00:00Z'),
        disabledReason: 'spam',
      });
      m.users.setDisabled.mockResolvedValue({
        id: 'u-1',
        email: 'reformed@actor.test',
        disabledAt: null,
        disabledReason: null,
      });
      const service = makeService(m);

      const res = await service.setUserDisabled('u-1', false, 'appeal accepted', ACTOR);

      expect(res.changed).toBe(true);
      expect(res.disabled).toBe(false);
      expect(res.disabledAt).toBeNull();
      expect(m.users.setDisabled).toHaveBeenCalledWith('u-1', false, null);
      expect(m.users.bumpTokenVersion).not.toHaveBeenCalled();
      expect(m.auth.revokeAllForUser).not.toHaveBeenCalled();
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: PlatformAuditAction.ENABLE_USER }),
      );
    });

    it('re-banning an already-banned user is a NO-OP (no write, no audit, no session churn)', async () => {
      const m = makeMocks();
      const at = new Date('2026-06-22T00:00:00Z');
      m.userRepo.findOne.mockResolvedValue({
        id: 'u-1',
        email: 'bad@actor.test',
        disabledAt: at,
        disabledReason: 'original reason',
      });
      const service = makeService(m);

      const res = await service.setUserDisabled('u-1', true, 'a different reason', ACTOR);

      expect(res.changed).toBe(false);
      expect(res.disabled).toBe(true);
      expect(res.disabledReason).toBe('original reason');
      expect(m.users.setDisabled).not.toHaveBeenCalled();
      expect(m.users.bumpTokenVersion).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('404s an unknown user id', async () => {
      const m = makeMocks();
      m.userRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);
      await expect(
        service.setUserDisabled('nope', true, 'some valid reason', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('organizations — downgrade to FREE', () => {
    it('sets plan=FREE + FREE limits, cancels the Stripe sub, and audits DOWNGRADE_ORG_PLAN', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        plan: OrgPlan.PROFESSIONAL,
        stripeSubscriptionId: 'sub_123',
      });
      const service = makeService(m);

      const res = await service.downgradeOrgPlan(ORG, 'chargeback fraud', ACTOR);

      expect(res.changed).toBe(true);
      expect(res.targetType).toBe('org');
      expect(m.orgRepo.update).toHaveBeenCalledWith(
        { id: ORG },
        expect.objectContaining({ plan: OrgPlan.FREE, limits: expect.any(Object) }),
      );
      expect(m.stripe.cancelSubscription).toHaveBeenCalledWith('sub_123');
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.DOWNGRADE_ORG_PLAN,
          targetType: 'org',
          targetId: ORG,
          metadata: expect.objectContaining({
            reason: 'chargeback fraud',
            before: { plan: OrgPlan.PROFESSIONAL },
            after: { plan: OrgPlan.FREE },
          }),
        }),
      );
    });

    it('a Stripe cancel failure never fails the (already-applied) local downgrade', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        plan: OrgPlan.STARTER,
        stripeSubscriptionId: 'sub_123',
      });
      m.stripe.cancelSubscription.mockRejectedValue(new Error('stripe boom'));
      const service = makeService(m);

      const res = await service.downgradeOrgPlan(ORG, 'fraud', ACTOR);

      expect(res.changed).toBe(true);
      expect(m.orgRepo.update).toHaveBeenCalled();
      expect(m.audit.record).toHaveBeenCalled();
    });

    it('skips Stripe when the org has no subscription id', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        plan: OrgPlan.STARTER,
        stripeSubscriptionId: null,
      });
      const service = makeService(m);

      await service.downgradeOrgPlan(ORG, 'fraud', ACTOR);

      expect(m.stripe.cancelSubscription).not.toHaveBeenCalled();
    });

    it('downgrading an already-FREE org is a NO-OP', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        plan: OrgPlan.FREE,
        stripeSubscriptionId: null,
      });
      const service = makeService(m);

      const res = await service.downgradeOrgPlan(ORG, 'fraud', ACTOR);

      expect(res.changed).toBe(false);
      expect(m.orgRepo.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
    });

    it('404s an unknown org id', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);
      await expect(
        service.downgradeOrgPlan('nope', 'some valid reason', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('org free period', () => {
    /** Complete org row — setOrgFreePeriod maps it into an AdminOrgSummary. */
    function makeOrgRow(partial: Partial<Record<string, unknown>> = {}) {
      return {
        id: ORG,
        name: 'Acme Signage',
        slug: 'acme-signage',
        plan: OrgPlan.FREE,
        createdAt: new Date('2026-05-01T00:00:00.000Z'),
        suspendedAt: null,
        suspendedReason: null,
        stripeCustomerId: null,
        freeExpiresAt: null,
        ...partial,
      };
    }

    it('sets an explicit expiry, audits stored + resolved before/after, and returns the summary', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue(makeOrgRow());
      const service = makeService(m);

      const res = await service.setOrgFreePeriod(
        ORG,
        '2026-09-01T00:00:00.000Z',
        'goodwill extension — ticket #812',
        ACTOR,
      );

      expect(m.orgRepo.update).toHaveBeenCalledWith(
        { id: ORG },
        { freeExpiresAt: new Date('2026-09-01T00:00:00.000Z') },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.SET_ORG_FREE_PERIOD,
          targetType: 'org',
          targetId: ORG,
          actorUserId: ACTOR.userId,
          actorEmail: ACTOR.email,
          ip: ACTOR.ip,
          metadata: expect.objectContaining({
            reason: 'goodwill extension — ticket #812',
            organizationId: ORG,
            targetLabel: 'Acme Signage',
            before: {
              freeExpiresAt: null,
              // Lazy default: createdAt (May 1) + FREE_PERIOD_MONTHS (1).
              resolvedFreeExpiresAt: '2026-06-01T00:00:00.000Z',
            },
            after: {
              freeExpiresAt: '2026-09-01T00:00:00.000Z',
              resolvedFreeExpiresAt: '2026-09-01T00:00:00.000Z',
            },
          }),
        }),
      );
      // The endpoint returns the console's org summary, already updated.
      expect(res.id).toBe(ORG);
      expect(res.freeExpiresAt).toBe('2026-09-01T00:00:00.000Z');
      expect(res.freeExpiresAtSource).toBe('stored');
    });

    it('clears the stored value back to the lazy default (null body)', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue(
        makeOrgRow({ freeExpiresAt: new Date('2026-09-01T00:00:00.000Z') }),
      );
      const service = makeService(m);

      const res = await service.setOrgFreePeriod(ORG, null, undefined, ACTOR);

      expect(m.orgRepo.update).toHaveBeenCalledWith(
        { id: ORG },
        { freeExpiresAt: null },
      );
      expect(m.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: PlatformAuditAction.SET_ORG_FREE_PERIOD,
          metadata: expect.objectContaining({
            before: expect.objectContaining({
              freeExpiresAt: '2026-09-01T00:00:00.000Z',
            }),
            after: {
              freeExpiresAt: null,
              resolvedFreeExpiresAt: '2026-06-01T00:00:00.000Z',
            },
          }),
        }),
      );
      expect(res.freeExpiresAt).toBe('2026-06-01T00:00:00.000Z');
      expect(res.freeExpiresAtSource).toBe('derived');
    });

    it('accepts a PAST date (deliberate lock) and still audits it', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue(makeOrgRow());
      const service = makeService(m);

      const res = await service.setOrgFreePeriod(
        ORG,
        '2020-01-01T00:00:00.000Z',
        'abuse — lock immediately',
        ACTOR,
      );

      expect(m.orgRepo.update).toHaveBeenCalledWith(
        { id: ORG },
        { freeExpiresAt: new Date('2020-01-01T00:00:00.000Z') },
      );
      expect(m.audit.record).toHaveBeenCalledTimes(1);
      expect(res.freeExpiresAt).toBe('2020-01-01T00:00:00.000Z');
    });

    it('re-submitting the already-stored value is a NO-OP (no write, no audit)', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue(
        makeOrgRow({ freeExpiresAt: new Date('2026-09-01T00:00:00.000Z') }),
      );
      const service = makeService(m);

      const res = await service.setOrgFreePeriod(
        ORG,
        '2026-09-01T00:00:00.000Z',
        undefined,
        ACTOR,
      );

      expect(m.orgRepo.update).not.toHaveBeenCalled();
      expect(m.audit.record).not.toHaveBeenCalled();
      expect(res.freeExpiresAt).toBe('2026-09-01T00:00:00.000Z');
      expect(res.freeExpiresAtSource).toBe('stored');
    });

    it('404s an unknown org id', async () => {
      const m = makeMocks();
      m.orgRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);
      await expect(
        service.setOrgFreePeriod('nope', null, undefined, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(m.audit.record).not.toHaveBeenCalled();
    });
  });

  describe('screen inspector', () => {
    it('current-content reports the resolved now-playing + moderation state', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue({
        id: 's-1',
        organizationId: ORG,
        name: 'Lobby',
        slug: 'lobby',
        enabled: true,
        moderationDisabledAt: new Date('2026-06-12T00:00:00Z'),
        moderationDisabledReason: 'reported',
      });
      m.orgRepo.findOne.mockResolvedValue({
        id: ORG,
        name: 'Acme Signage',
        suspendedAt: null,
      });
      m.screens.getNowPlaying.mockResolvedValue({
        source: 'playlist',
        playlistId: 'p-1',
        playlistName: 'Morning loop',
        totalItems: 3,
        currentItemIndex: 0,
        currentCompositionId: 'c-1',
        currentCompositionName: 'Welcome',
        advanceAt: null,
        emergencyOverrideUrl: null,
        activeScheduleId: null,
        activeScheduleName: null,
      });
      const service = makeService(m);

      const res = await service.getScreenCurrentContent('s-1');

      expect(m.screens.getNowPlaying).toHaveBeenCalledWith(ORG, 's-1');
      expect(res.screen.organizationName).toBe('Acme Signage');
      expect(res.screen.moderationDisabledAt).toBe('2026-06-12T00:00:00.000Z');
      expect(res.screen.moderationDisabledReason).toBe('reported');
      expect(res.screen.orgSuspendedAt).toBeNull();
      expect(res.nowPlaying.source).toBe('playlist');
      expect(res.nowPlaying.playlistName).toBe('Morning loop');
    });

    it('proof-of-play delegates to AnalyticsService scoped to the screen’s OWN org + id', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue({
        id: 's-1',
        organizationId: ORG,
        name: 'Lobby',
      });
      m.analytics.proofOfPlay.mockResolvedValue({ items: [], nextCursor: null });
      const service = makeService(m);

      await service.getScreenProofOfPlay('s-1', {
        from: '2026-06-11T00:00:00.000Z',
        to: '2026-06-12T00:00:00.000Z',
        pageSize: 50,
      });

      expect(m.analytics.proofOfPlay).toHaveBeenCalledWith(
        ORG,
        {
          screenId: 's-1',
          from: '2026-06-11T00:00:00.000Z',
          to: '2026-06-12T00:00:00.000Z',
        },
        undefined,
        50,
      );
    });

    it('404s an unknown screen id on the inspector reads', async () => {
      const m = makeMocks();
      m.screenRepo.findOne.mockResolvedValue(null);
      const service = makeService(m);
      await expect(service.getScreenCurrentContent('nope')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        service.getScreenProofOfPlay('nope', { pageSize: 100 }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('controller guard gate', () => {
    it('the free-period route sits behind the class-level admin-identity guards', () => {
      // Class-level guards apply to EVERY route on the controller — pin the
      // exact stack so a refactor can never silently drop the admin gate
      // from the new mutation.
      const guards = Reflect.getMetadata(
        '__guards__',
        AdminModerationController,
      ) as unknown[];
      expect(guards).toEqual([
        AdminProxyGuard,
        CfAccessGuard,
        AdminAuthGuard,
        RequireActivatedTotpGuard,
      ]);

      // And the route itself is registered as PATCH orgs/:id/free-period.
      const handler = AdminModerationController.prototype.setOrgFreePeriod;
      expect(Reflect.getMetadata('path', handler)).toBe('orgs/:id/free-period');
      expect(Reflect.getMetadata('method', handler)).toBe(RequestMethod.PATCH);
    });
  });
});
