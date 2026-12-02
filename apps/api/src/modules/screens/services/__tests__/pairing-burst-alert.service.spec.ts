import 'reflect-metadata';
import { OrgRole } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import type { Redis } from 'ioredis';
import { Membership } from '../../../organizations/entities/membership.entity';
import { MailService } from '../../../../mail/mail.service';
import { PairingBurstAlertService } from '../pairing-burst-alert.service';

/**
 * Targeted unit tests for the pairing-redesign P2.2 burst-fail owner alert.
 *
 * The service is on the pairing hot path's failure branch, so the invariants are:
 *  - DEBOUNCE: the FIRST trip in a window claims the Redis key (SET NX EX → "OK")
 *    and sends; a subsequent trip finds it set and bails → one burst = one email.
 *  - DARK-SAFE: it reuses the global MailService (console transport when no
 *    SMTP/Resend); it never requires an env flag and never throws when mail is
 *    unconfigured.
 *  - NEVER THROWS: Redis / repo / mail failures degrade to a log line, never an
 *    exception into the caller.
 */
describe('PairingBurstAlertService', () => {
  function makeRedis(setResult: 'OK' | null): { set: jest.Mock } {
    return { set: jest.fn(async () => setResult) };
  }

  function makeMembershipRepo(emails: Array<string | null>): {
    find: jest.Mock;
  } {
    return {
      find: jest.fn(async () =>
        emails.map((email) => ({ user: email === null ? undefined : { email } })),
      ),
    };
  }

  function makeConfig(): { get: jest.Mock } {
    return {
      get: jest.fn((key: string): unknown => {
        if (key === 'PAIRING_BURST_ALERT_DEBOUNCE_SECONDS') return 900;
        if (key === 'APP_URL') return 'https://app.vewport.test';
        throw new Error('unexpected config key ' + key);
      }),
    };
  }

  function makeService(opts: {
    redis: { set: jest.Mock };
    membershipRepo: { find: jest.Mock };
    mail: { send: jest.Mock };
  }): PairingBurstAlertService {
    return new PairingBurstAlertService(
      opts.redis as unknown as Redis,
      opts.membershipRepo as unknown as Repository<Membership>,
      opts.mail as unknown as MailService,
      makeConfig() as never,
    );
  }

  it('sends to every active owner email on the first trip (debounce key claimed)', async () => {
    const redis = makeRedis('OK');
    const membershipRepo = makeMembershipRepo([
      'owner1@example.com',
      'owner2@example.com',
    ]);
    const mail = { send: jest.fn(async () => undefined) };
    const svc = makeService({ redis, membershipRepo, mail });

    await svc.notifyBurst('org-1', { screenId: 'scr-1', screenName: 'Lobby', attempts: 9 });

    // Debounce key is the per-org key, set NX with the configured TTL.
    expect(redis.set).toHaveBeenCalledWith(
      'pairburst:org:org-1',
      expect.any(String),
      'EX',
      900,
      'NX',
    );
    // Owner lookup is org-scoped to active OWNERs.
    expect(membershipRepo.find).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', role: OrgRole.OWNER, isActive: true },
      relations: ['user'],
    });
    expect(mail.send).toHaveBeenCalledTimes(2);
    const sent = (
      mail.send.mock.calls as unknown as ReadonlyArray<readonly [{ to: string }]>
    ).map((call) => call[0].to);
    expect(sent).toEqual(['owner1@example.com', 'owner2@example.com']);
  });

  it('debounces: a trip that does NOT claim the key sends nothing (one burst = one alert)', async () => {
    const redis = makeRedis(null); // key already set → not claimed
    const membershipRepo = makeMembershipRepo(['owner1@example.com']);
    const mail = { send: jest.fn(async () => undefined) };
    const svc = makeService({ redis, membershipRepo, mail });

    await svc.notifyBurst('org-1', { attempts: 9 });

    expect(membershipRepo.find).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('is dark-safe: a throwing mail transport never propagates', async () => {
    const redis = makeRedis('OK');
    const membershipRepo = makeMembershipRepo(['owner1@example.com']);
    const mail = {
      send: jest.fn(async () => {
        throw new Error('SMTP down');
      }),
    };
    const svc = makeService({ redis, membershipRepo, mail });

    // Must not throw despite the mail failure.
    await expect(svc.notifyBurst('org-1', { attempts: 9 })).resolves.toBeUndefined();
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('does not throw when the org has no active owner email', async () => {
    const redis = makeRedis('OK');
    const membershipRepo = makeMembershipRepo([null]); // owner with no user/email
    const mail = { send: jest.fn(async () => undefined) };
    const svc = makeService({ redis, membershipRepo, mail });

    await expect(svc.notifyBurst('org-1', { attempts: 9 })).resolves.toBeUndefined();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('with a null org: debounces on the anonymous key and sends no email', async () => {
    const redis = makeRedis('OK');
    const membershipRepo = makeMembershipRepo(['owner1@example.com']);
    const mail = { send: jest.fn(async () => undefined) };
    const svc = makeService({ redis, membershipRepo, mail });

    await svc.notifyBurst(null, { attempts: 9 });

    expect(redis.set).toHaveBeenCalledWith(
      'pairburst:anon',
      expect.any(String),
      'EX',
      900,
      'NX',
    );
    // No org → no addressable owner.
    expect(membershipRepo.find).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('never throws even when Redis itself fails (sends anyway, swallows)', async () => {
    const redis = {
      set: jest.fn(async () => {
        throw new Error('redis down');
      }),
    };
    const membershipRepo = makeMembershipRepo(['owner1@example.com']);
    const mail = { send: jest.fn(async () => undefined) };
    const svc = makeService({ redis, membershipRepo, mail });

    await expect(svc.notifyBurst('org-1', { attempts: 9 })).resolves.toBeUndefined();
    // Falls through to a no-debounce send rather than swallowing the alert.
    expect(mail.send).toHaveBeenCalledTimes(1);
  });
});
