import 'reflect-metadata';
import { EmailPreferenceCategory } from '@vewport/shared-types';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { User } from '../../users/entities/user.entity';
import { LifecycleSend } from '../entities/lifecycle-send.entity';
import { LifecycleConsentService } from '../lifecycle-consent.service';
import { UnsubscribeService } from '../unsubscribe.service';
import { CAMPAIGNS, LifecycleService } from '../lifecycle.service';
import type { RenderedEmail } from '../email-templates';

const ENV: Record<string, string> = {
  UNSUBSCRIBE_SECRET: 'test-secret',
  API_URL: 'http://api.test',
  APP_URL: 'http://app.test',
};

function configMock(): ConfigService<EnvConfig, true> {
  return {
    get: (key: string) => ENV[key],
  } as unknown as ConfigService<EnvConfig, true>;
}

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    email: 'owner@example.com',
    firstName: 'Ada',
    marketingConsentAt: null,
    marketingConsentSource: null,
    marketingUnsubscribedAt: null,
    lifecycleEmailPausedUntil: null,
    emailPrefs: {},
    ...overrides,
  } as User;
}

const RENDERED: RenderedEmail = { subject: 's', html: '<p>h</p>', text: 't' };

describe('UnsubscribeService', () => {
  const unsub = new UnsubscribeService(configMock());

  it('verifies a correctly-signed token and rejects tampering', () => {
    const sig = unsub.sign('user-1', 'all');
    expect(unsub.verify('user-1', 'all', sig)).toBe(true);
    expect(unsub.verify('user-1', 'all', sig.replace(/.$/, '0'))).toBe(false);
    expect(unsub.verify('user-1', 'product', sig)).toBe(false);
    expect(unsub.verify('user-2', 'all', sig)).toBe(false);
  });

  it('builds a one-click URL and the List-Unsubscribe headers', () => {
    const url = unsub.buildUrl('user-1');
    expect(url).toContain('http://api.test/v1/unsubscribe?');
    expect(url).toContain('u=user-1');
    const headers = unsub.buildHeaders('user-1');
    expect(headers['List-Unsubscribe']).toBe(`<${url}>`);
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });
});

describe('LifecycleConsentService.canSendMarketing', () => {
  const svc = new LifecycleConsentService(
    { count: jest.fn(), insert: jest.fn() } as unknown as Repository<LifecycleSend>,
  );
  const P = EmailPreferenceCategory.PRODUCT;

  it('requires explicit opt-in', () => {
    expect(svc.canSendMarketing(makeUser(), P)).toBe(false);
    expect(svc.canSendMarketing(makeUser({ marketingConsentAt: new Date() }), P)).toBe(true);
  });

  it('a hard unsubscribe supersedes consent', () => {
    const u = makeUser({ marketingConsentAt: new Date(), marketingUnsubscribedAt: new Date() });
    expect(svc.canSendMarketing(u, P)).toBe(false);
  });

  it('an active pause blocks sending', () => {
    const future = new Date(Date.now() + 60_000);
    const u = makeUser({ marketingConsentAt: new Date(), lifecycleEmailPausedUntil: future });
    expect(svc.canSendMarketing(u, P)).toBe(false);
  });

  it('an explicit category opt-out disables only that category', () => {
    const u = makeUser({ marketingConsentAt: new Date(), emailPrefs: { product: false } });
    expect(svc.canSendMarketing(u, P)).toBe(false);
    expect(svc.canSendMarketing(u, EmailPreferenceCategory.LIFECYCLE)).toBe(true);
  });
});

describe('LifecycleService.send gating', () => {
  function build() {
    const mail = { send: jest.fn().mockResolvedValue(undefined) };
    const consent = {
      canSendMarketing: jest.fn().mockReturnValue(true),
      hasRecentSend: jest.fn().mockResolvedValue(false),
      alreadySent: jest.fn().mockResolvedValue(false),
      recordSend: jest.fn().mockResolvedValue(true),
    };
    const unsub = new UnsubscribeService(configMock());
    const svc = new LifecycleService(
      configMock(),
      mail as never,
      consent as never,
      unsub,
    );
    return { svc, mail, consent };
  }

  it('sends a transactional campaign without consulting marketing consent', async () => {
    const { svc, mail, consent } = build();
    const ok = await svc.send(makeUser(), CAMPAIGNS.WELCOME, RENDERED);
    expect(ok).toBe(true);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(consent.canSendMarketing).not.toHaveBeenCalled();
    expect(consent.recordSend).toHaveBeenCalledWith('user-1', 'welcome_d0');
    // Transactional carries NO List-Unsubscribe header.
    expect(mail.send.mock.calls[0][0].headers).toBeUndefined();
  });

  it('skips a marketing campaign when consent is absent', async () => {
    const { svc, mail, consent } = build();
    consent.canSendMarketing.mockReturnValue(false);
    const ok = await svc.send(makeUser(), CAMPAIGNS.DORMANT, RENDERED);
    expect(ok).toBe(false);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('respects the frequency cap for marketing campaigns', async () => {
    const { svc, mail, consent } = build();
    consent.hasRecentSend.mockResolvedValue(true);
    const ok = await svc.send(makeUser(), CAMPAIGNS.DORMANT, RENDERED);
    expect(ok).toBe(false);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('sends a consented marketing campaign WITH a List-Unsubscribe header', async () => {
    const { svc, mail } = build();
    const ok = await svc.send(makeUser({ marketingConsentAt: new Date() }), CAMPAIGNS.DORMANT, RENDERED);
    expect(ok).toBe(true);
    expect(mail.send.mock.calls[0][0].headers['List-Unsubscribe']).toContain('/v1/unsubscribe?');
  });

  it('never re-sends a campaign already in the ledger (fire-once)', async () => {
    const { svc, mail, consent } = build();
    consent.alreadySent.mockResolvedValue(true);
    const ok = await svc.send(makeUser(), CAMPAIGNS.WELCOME, RENDERED);
    expect(ok).toBe(false);
    expect(mail.send).not.toHaveBeenCalled();
  });
});
