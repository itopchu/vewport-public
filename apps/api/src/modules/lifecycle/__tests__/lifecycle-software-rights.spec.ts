import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import { OrgPlan, OrgRole } from '@vewport/shared-types';
import type { FindManyOptions, Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import type { SoftwareRightsService } from '../../../common/limits/software-rights.service';
import type { SweepCoordinatorService } from '../../../common/sweeps/sweep-coordinator.service';
import type { Organization } from '../../organizations/entities/organization.entity';
import type { Membership } from '../../organizations/entities/membership.entity';
import type { User } from '../../users/entities/user.entity';
import { LifecycleSchedulerService } from '../lifecycle-scheduler.service';
import { CAMPAIGNS, type LifecycleService } from '../lifecycle.service';
import { welcomeEmail, type EmailContext } from '../email-templates';

const NOW = new Date('2026-11-05T12:00:00.000Z');
const orgId = '06434163-130a-4438-83dd-851c6652ba76';
const context: EmailContext = { firstName: 'Owned', appUrl: 'https://owned.example.invalid',
  manageUrl: 'https://owned.example.invalid/preferences', unsubscribeUrl: 'https://owned.example.invalid/unsubscribe' };

interface CampaignRunner {
  runCountdown(now: Date): Promise<number>;
  runWinback(now: Date): Promise<number>;
  runWelcome(now: Date): Promise<number>;
  runDormant(now: Date): Promise<number>;
}

function build(selfDeployed: boolean, active = false, omitProvider = false) {
  const owner = { id: '6fbb06d2-37c4-4352-ab6f-279d90759445', email: 'owned@example.invalid', firstName: 'Owned' } as User;
  const org = { id: orgId, plan: OrgPlan.FREE, freeExpiresAt: new Date(NOW.getTime() + 3 * 86400000) } as Organization;
  const find = jest.fn(async (_options: FindManyOptions<Organization>): Promise<Organization[]> => [org]);
  const members = jest.fn(async (_options: FindManyOptions<Membership>): Promise<Membership[]> => [{ user: owner } as Membership]);
  const send = jest.fn(async (..._args: Parameters<LifecycleService['send']>) => true);
  const lifecycle = { send, buildContext: jest.fn((_user: User, extras: Partial<EmailContext> = {}) => ({ ...context, ...extras })) };
  const rights = { isSelfDeployed: jest.fn(() => selfDeployed), hasPurchasedVersion: jest.fn(() => active) };
  const config = { get: (key: string): unknown => key === 'LIFECYCLE_ENABLED' ? true : key === 'DORMANT_DAYS' ? 30 : false };
  const service = new LifecycleSchedulerService(config as unknown as ConfigService<EnvConfig, true>,
    { find } as unknown as Repository<Organization>, { find: members } as unknown as Repository<Membership>,
    lifecycle as unknown as LifecycleService, {} as SweepCoordinatorService,
    omitProvider ? undefined : rights as unknown as SoftwareRightsService);
  return { runner: service as unknown as CampaignRunner, find, members, send, owner, rights };
}

describe('Lifecycle software-rights notification boundary', () => {
  it.each([true, false])('suppresses free countdown and winback before queries for explicit self-profile (active=%s)', async active => {
    const fixture = build(true, active);
    expect(await fixture.runner.runCountdown(NOW)).toBe(0);
    expect(await fixture.runner.runWinback(NOW)).toBe(0);
    expect(fixture.find).not.toHaveBeenCalled();
    expect(fixture.members).not.toHaveBeenCalled();
    expect(fixture.send).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves legacy countdown and winback including optional-provider compatibility (omitted=%s)', async omitted => {
    const fixture = build(false, false, omitted);
    expect(await fixture.runner.runCountdown(NOW)).toBe(1);
    expect(await fixture.runner.runWinback(NOW)).toBe(1);
    expect(fixture.find).toHaveBeenCalledTimes(2);
    expect(fixture.members).toHaveBeenCalledWith({ where: { organizationId: orgId, role: OrgRole.OWNER, isActive: true }, relations: ['user'] });
    expect(fixture.send.mock.calls.map(call => call[1].key)).toEqual([CAMPAIGNS.FREE_COUNTDOWN_3.key, CAMPAIGNS.WINBACK.key]);
  });

  it('keeps normal welcome and consent-gated dormant dispatch for self-profile without the false free offer', async () => {
    const fixture = build(true);
    expect(await fixture.runner.runWelcome(NOW)).toBe(1);
    expect(await fixture.runner.runDormant(NOW)).toBe(1);
    expect(fixture.send.mock.calls[0][1]).toBe(CAMPAIGNS.WELCOME);
    expect(fixture.send.mock.calls[0][2].html).toContain('Open your dashboard');
    expect(fixture.send.mock.calls[0][2].text).toContain('1. Design');
    expect(fixture.send.mock.calls[0][2].html).not.toContain('Free for 1 month');
    expect(fixture.send.mock.calls[0][2].text).not.toContain('Free for 1 month');
    expect(fixture.send.mock.calls[1][1]).toBe(CAMPAIGNS.DORMANT);
    expect(fixture.send.mock.calls[1][1].transactional).toBe(false);
  });

  it('preserves the legacy welcome default and removes only the offer in explicit self-profile rendering', () => {
    const legacy = welcomeEmail(context), local = welcomeEmail(context, false);
    expect(legacy.html).toContain('Free for 1 month on 1 screen');
    expect(legacy.text).toContain('Free for 1 month on 1 screen');
    expect(local.subject).toBe(legacy.subject);
    expect(local.html).toContain(context.manageUrl);
    expect(local.text).toContain(context.unsubscribeUrl);
    expect(local.html).not.toContain('Free for 1 month');
    expect(local.text).not.toContain('Free for 1 month');
  });

  it('keeps the free offer on the ordinary legacy scheduler path without an optional rights provider', async () => {
    const fixture = build(false, false, true);
    expect(await fixture.runner.runWelcome(NOW)).toBe(1);
    expect(fixture.send.mock.calls[0][2].html).toContain('Free for 1 month on 1 screen');
    expect(fixture.send.mock.calls[0][2].text).toContain('Free for 1 month on 1 screen');
  });
});
