import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import type { BoundedMailOutcome, MailService } from '../../../mail/mail.service';
import { User } from '../../users/entities/user.entity';
import type { LifecycleConsentService } from '../lifecycle-consent.service';
import { CAMPAIGNS, LifecycleService } from '../lifecycle.service';
import type { UnsubscribeService } from '../unsubscribe.service';

function fixture() {
  const mail = { sendOnce: jest.fn(async (): Promise<BoundedMailOutcome> => ({ status: 'accepted', closed: true })) };
  const consent = { canSendMarketing: jest.fn(() => false), hasRecentSend: jest.fn(async () => false),
    alreadySent: jest.fn(async () => false), recordSend: jest.fn(async () => true) };
  const service = new LifecycleService({ get: () => 'https://owned.example.invalid' } as unknown as ConfigService<EnvConfig, true>,
    mail as unknown as MailService, consent as unknown as LifecycleConsentService,
    { buildHeaders: jest.fn(() => ({})) } as unknown as UnsubscribeService);
  const user: User = Object.assign(new User(), { id: 'owned-user', email: 'owned@example.invalid', deletedAt: null, disabledAt: null });
  const controller = new AbortController();
  const deliver = () => service.sendDetailed(user, CAMPAIGNS.WELCOME, { subject: 'Owned', text: 'Owned', html: '<p>Owned</p>' },
    { signal: controller.signal, timeoutMs: 500, idempotencyKey: 'owned-key' });
  return { service, mail, consent, user, controller, deliver };
}

describe('durable lifecycle delivery outcomes', () => {
  beforeAll(() => { jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined); });
  afterAll(() => jest.restoreAllMocks());

  it('distinguishes existing ledger from transport acceptance without sending twice', async () => {
    const f = fixture(); f.consent.alreadySent.mockResolvedValue(true);
    expect(await f.deliver()).toEqual({ status: 'already-sent', closed: true }); expect(f.mail.sendOnce).not.toHaveBeenCalled();
  });
  it('keeps transactional consent semantics while recording accepted mail', async () => {
    const f = fixture(); expect(await f.deliver()).toEqual({ status: 'accepted', closed: true });
    expect(f.consent.canSendMarketing).not.toHaveBeenCalled(); expect(f.consent.hasRecentSend).not.toHaveBeenCalled();
    expect(f.consent.recordSend).toHaveBeenCalledWith(f.user.id, CAMPAIGNS.WELCOME.key);
  });
  it.each(['failed', 'uncertain', 'aborted'] as const)('preserves %s transport outcome without a successful-send record', async status => {
    const f = fixture(); f.mail.sendOnce.mockResolvedValue({ status, closed: true });
    expect(await f.deliver()).toEqual({ status, closed: true }); expect(f.consent.recordSend).not.toHaveBeenCalled();
  });
  it('retains uncertainty after accepted mail and a lost ledger write', async () => {
    const f = fixture(); f.consent.recordSend.mockRejectedValue(new Error('PRIVATE_DB_DETAIL'));
    expect(await f.deliver()).toEqual({ status: 'uncertain', closed: true }); expect(f.mail.sendOnce).toHaveBeenCalledTimes(1);
  });
  it('treats a ledger lookup failure as preparation failure before any transport', async () => {
    const f = fixture(); f.consent.alreadySent.mockRejectedValue(new Error('PRIVATE_DB_DETAIL'));
    expect(await f.deliver()).toEqual({ status: 'failed', closed: true }); expect(f.mail.sendOnce).not.toHaveBeenCalled();
  });
  it('rechecks cancellation after a delayed ledger lookup and never opens transport', async () => {
    const f = fixture(); f.consent.alreadySent.mockImplementation(async () => { f.controller.abort(); return false; });
    expect(await f.deliver()).toEqual({ status: 'aborted', closed: true }); expect(f.mail.sendOnce).not.toHaveBeenCalled();
  });
  it('stops callers after an unexpected exception once transport may have started', async () => {
    const f = fixture(); f.mail.sendOnce.mockRejectedValue(new Error('PRIVATE_PROVIDER_DETAIL'));
    expect(await f.deliver()).toEqual({ status: 'uncertain', closed: false }); expect(f.consent.recordSend).not.toHaveBeenCalled();
  });
  it.each(['deletedAt', 'disabledAt'] as const)('suppresses a recipient with %s before transport', async field => {
    const f = fixture(); f.user[field] = new Date(); expect(await f.deliver()).toEqual({ status: 'suppressed', closed: true });
    expect(f.mail.sendOnce).not.toHaveBeenCalled();
  });
});
