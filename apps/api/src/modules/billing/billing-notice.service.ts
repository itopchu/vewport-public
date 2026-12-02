import { Injectable, Logger, OnApplicationShutdown, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailPreferenceCategory, OrgRole } from '@vewport/shared-types';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, LessThanOrEqual, type EntityManager } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';
import { LifecycleService, type LifecycleDeliveryOutcome } from '../lifecycle/lifecycle.service';
import { dunningActionRequiredEmail, dunningPaymentFailedEmail } from '../lifecycle/email-templates';
import { Membership } from '../organizations/entities/membership.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { BillingNoticeIntent, type BillingNoticeKind, type BillingNoticeReason, type BillingNoticeState } from './entities/billing-notice-intent.entity';

interface NoticeAttempt { organizationId: string; id: string; token: string; deadlineAt: number }
type NoticeOutcome = LifecycleDeliveryOutcome | { status: 'deferred' | 'episode-ended' | 'recipient-unavailable' | 'self-deployed'; closed: true };

/** Billing-specific durable ownership. Never hold a SQL lock across mail I/O. */
@Injectable()
export class BillingNoticeService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(BillingNoticeService.name);
  private timer: NodeJS.Timeout | null = null;
  private activeSweep: Promise<number> | null = null;
  private activeController: AbortController | null = null;
  private stopping = false;

  constructor(private readonly source: DataSource, private readonly config: ConfigService<EnvConfig, true>,
    private readonly lifecycle: LifecycleService, private readonly rights: SoftwareRightsService) {}

  isEnabled(): boolean { return this.config.get('BILLING_NOTICE_INTENTS_ENABLED', { infer: true }) === true; }

  /** Caller owns Event→Org locks. Capacity failure rolls back dunning AND its receipt. */
  async admit(manager: EntityManager, org: Organization, sourceEventId: string, kind: BillingNoticeKind, graceDeadline: Date): Promise<number> {
    if (!manager.queryRunner?.isTransactionActive) throw new ServiceUnavailableException('Billing notice admission requires a transaction');
    if (!org.pastDueSince || !org.stripeSubscriptionId || this.rights.isSelfDeployed()) return 0;
    const maxRecipients = this.config.get('BILLING_NOTICE_MAX_RECIPIENTS', { infer: true });
    const owners = await manager.getRepository(Membership).find({ where: { organizationId: org.id, role: OrgRole.OWNER, isActive: true },
      select: { userId: true }, order: { userId: 'ASC' }, take: maxRecipients + 1 });
    if (owners.length > maxRecipients) throw new ServiceUnavailableException('Billing notice recipient capacity reached');
    const repo = manager.getRepository(BillingNoticeIntent);
    const episode = { organizationId: org.id, subscriptionId: org.stripeSubscriptionId, episodeAt: org.pastDueSince, kind };
    const existing = await repo.find({ where: episode, select: { userId: true } });
    const recipients = owners.filter(owner => !existing.some(row => row.userId === owner.userId));
    if (recipients.length === 0) return 0;
    const count = await repo.count({ where: { organizationId: org.id } });
    if (count + recipients.length > this.config.get('BILLING_NOTICE_MAX_ROWS_PER_ORG', { infer: true })) {
      throw new ServiceUnavailableException('Billing notice retained-row capacity reached');
    }
    await repo.save(recipients.map(owner => repo.create({ ...episode, userId: owner.userId, sourceEventId, graceDeadline,
      state: 'pending', attempts: 0, attemptToken: null, nextAttemptAt: new Date(), lastReason: null, completedAt: null })));
    this.logger.log('Admitted ' + recipients.length + ' durable billing notice intent(s) for org ' + org.id);
    return recipients.length;
  }

  onModuleInit(): void {
    if (!this.isEnabled() || !this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true }) || this.stopping || this.timer) return;
    const tick = (): void => { void this.sweep().catch(() => this.failure('Billing notice sweep failed')); };
    this.timer = setInterval(tick, this.config.get('BILLING_NOTICE_INTERVAL_MS', { infer: true }));
    this.timer.unref(); tick();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stop(); this.activeController?.abort();
    if (!this.activeSweep) return;
    const wait = this.activeSweep.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const settled = await Promise.race([wait.then(() => true), new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), this.config.get('BILLING_NOTICE_IO_TIMEOUT_MS', { infer: true }) + 3000);
    })]);
    if (timer) clearTimeout(timer);
    if (!settled) {
      this.failure('Billing notice shutdown closure is unconfirmed');
      throw new ServiceUnavailableException('Billing notice shutdown closure is unconfirmed');
    }
  }

  sweep(): Promise<number> {
    if (this.stopping || !this.isEnabled() || this.activeSweep) return Promise.resolve(0);
    const work = this.runSweep(); this.activeSweep = work;
    return work.finally(() => { if (this.activeSweep === work) this.activeSweep = null; });
  }

  private async runSweep(): Promise<number> {
    try {
      // Bounded cross-tenant system discovery; every subsequent access is scoped.
      const now = new Date();
      const rows = await this.source.getRepository(BillingNoticeIntent).find({ where: [
        { state: 'pending', nextAttemptAt: LessThanOrEqual(now) }, { state: 'sending', nextAttemptAt: LessThanOrEqual(now) },
      ], select: { id: true, organizationId: true }, order: { nextAttemptAt: 'ASC', id: 'ASC' },
      take: this.config.get('BILLING_NOTICE_BATCH_SIZE', { infer: true }) });
      let attempts = 0;
      for (const row of rows) {
        if (this.stopping) break;
        try {
          const attempt = await this.claim(row.organizationId, row.id);
          if (!attempt) continue;
          const controller = new AbortController(); this.activeController = controller;
          const deadline = setTimeout(() => controller.abort(), Math.max(0, attempt.deadlineAt - Date.now()));
          if (this.stopping) controller.abort();
          let result: NoticeOutcome;
          try { result = await this.deliver(attempt, controller.signal); }
          finally { clearTimeout(deadline); }
          attempts++;
          if (!result.closed) this.stop();
          await this.settle(attempt, result);
          this.activeController = null;
        } catch {
          this.activeController?.abort(); this.activeController = null;
          this.failure('Billing notice checkpoint failed; durable ownership retained');
        }
      }
      return attempts;
    } catch {
      this.failure('Billing notice discovery failed');
      throw new ServiceUnavailableException('Billing notice discovery is unavailable');
    }
  }

  private async lock(manager: EntityManager, organizationId: string, id: string) {
    const org = await manager.getRepository(Organization).findOne({ where: { id: organizationId },
      lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' } });
    if (!org) return null;
    const row = await manager.getRepository(BillingNoticeIntent).findOne({ where: { id, organizationId },
      lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' } });
    return row ? { org, row } : null;
  }

  private async claim(organizationId: string, id: string): Promise<NoticeAttempt | null> {
    return this.source.transaction(async manager => {
      const locked = await this.lock(manager, organizationId, id);
      if (!locked || this.stopping) return null;
      const { org, row } = locked; const repo = manager.getRepository(BillingNoticeIntent);
      if (row.nextAttemptAt.getTime() > Date.now()) return null;
      if (row.state === 'sending') {
        // A crashed/lost sender may already have been accepted externally. Never
        // reinterpret its expired lease as proof that retrying is harmless.
        this.finish(row, 'uncertain', 'lease-expired'); await repo.save(row); return null;
      }
      if (row.state !== 'pending') return null;
      const reason = this.episodeReason(org, row);
      if (reason) { this.finish(row, 'suppressed', reason); await repo.save(row); return null; }
      if (org.suspendedAt) {
        row.lastReason = 'workspace-unavailable'; row.nextAttemptAt = new Date(Date.now() + this.interval());
        await repo.save(row); this.logger.log('Deferred durable billing notice for suspended org ' + organizationId); return null;
      }
      if (row.attempts >= this.config.get('BILLING_NOTICE_MAX_ATTEMPTS', { infer: true })) {
        this.finish(row, 'exhausted', 'attempt-limit'); await repo.save(row); return null;
      }
      row.state = 'sending'; row.attempts++; row.attemptToken = randomUUID(); row.lastReason = null;
      const deadlineAt = Date.now() + this.config.get('BILLING_NOTICE_IO_TIMEOUT_MS', { infer: true });
      row.nextAttemptAt = new Date(deadlineAt + this.interval() + 3000);
      await repo.save(row);
      this.logger.log('Claimed durable billing notice for org ' + organizationId);
      return { organizationId, id, token: row.attemptToken, deadlineAt };
    });
  }

  private episodeReason(org: Organization, row: BillingNoticeIntent): 'self-deployed' | 'episode-ended' | null {
    if (this.rights.isSelfDeployed()) return 'self-deployed';
    return org.stripeSubscriptionId !== row.subscriptionId || org.pastDueSince?.getTime() !== row.episodeAt.getTime() ? 'episode-ended' : null;
  }

  private async deliver(attempt: NoticeAttempt, signal: AbortSignal): Promise<NoticeOutcome> {
    if (signal.aborted || this.stopping) return { status: 'aborted', closed: true };
    const org = await this.source.getRepository(Organization).findOne({ where: { id: attempt.organizationId } });
    if (signal.aborted || Date.now() >= attempt.deadlineAt) return { status: 'aborted', closed: true };
    const row = await this.source.getRepository(BillingNoticeIntent).findOne({ where: { id: attempt.id, organizationId: attempt.organizationId,
      state: 'sending', attemptToken: attempt.token } });
    if (signal.aborted || Date.now() >= attempt.deadlineAt) return { status: 'aborted', closed: true };
    if (!org || !row || row.nextAttemptAt.getTime() <= Date.now()) return { status: 'episode-ended', closed: true };
    const reason = this.episodeReason(org, row); if (reason) return { status: reason, closed: true };
    if (org.suspendedAt) return { status: 'deferred', closed: true };
    const membership = await this.source.getRepository(Membership).findOne({ where: { organizationId: org.id, userId: row.userId,
      role: OrgRole.OWNER, isActive: true }, relations: ['user'] });
    const user = membership?.user;
    if (!user || user.deletedAt || user.disabledAt || !user.email) return { status: 'recipient-unavailable', closed: true };
    if (signal.aborted || this.stopping || attempt.deadlineAt - Date.now() < 100) return { status: 'aborted', closed: true };
    const campaign = { key: 'billing_' + createHash('sha256').update(JSON.stringify([
      row.organizationId, row.subscriptionId, row.episodeAt.toISOString(), row.kind,
    ])).digest('hex').slice(0, 56),
      category: EmailPreferenceCategory.LIFECYCLE, transactional: true };
    const context = this.lifecycle.buildContext(user, { orgName: org.name,
      graceDeadline: row.graceDeadline.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) });
    const rendered = row.kind === 'failed' ? dunningPaymentFailedEmail(context) : dunningActionRequiredEmail(context);
    return this.lifecycle.sendDetailed(user, campaign, rendered, { signal,
      timeoutMs: Math.min(this.config.get('BILLING_NOTICE_IO_TIMEOUT_MS', { infer: true }), attempt.deadlineAt - Date.now()),
      idempotencyKey: 'billing_notice_' + row.id });
  }

  private async settle(attempt: NoticeAttempt, result: NoticeOutcome): Promise<void> {
    await this.source.transaction(async manager => {
      const locked = await this.lock(manager, attempt.organizationId, attempt.id);
      if (!locked || locked.row.state !== 'sending' || locked.row.attemptToken !== attempt.token) return;
      const row = locked.row;
      if (!result.closed) this.finish(row, 'uncertain', 'closure-unconfirmed');
      else if (result.status === 'accepted' || result.status === 'already-sent') this.finish(row, 'delivered', null);
      else if (result.status === 'uncertain') this.finish(row, 'uncertain', 'delivery-uncertain');
      else if (result.status === 'episode-ended' || result.status === 'self-deployed' || result.status === 'recipient-unavailable') {
        this.finish(row, 'suppressed', result.status);
      } else if (result.status === 'suppressed') this.finish(row, 'suppressed', 'recipient-unavailable');
      else if (row.attempts >= this.config.get('BILLING_NOTICE_MAX_ATTEMPTS', { infer: true })) this.finish(row, 'exhausted', 'attempt-limit');
      else {
        row.state = 'pending'; row.attemptToken = null;
        row.lastReason = result.status === 'aborted' ? 'shutdown' : result.status === 'deferred' ? 'workspace-unavailable' : 'delivery-failed';
        const backoff = Math.min(this.config.get('BILLING_NOTICE_RETRY_MAX_MS', { infer: true }),
          this.config.get('BILLING_NOTICE_RETRY_BASE_MS', { infer: true }) * 2 ** Math.min(row.attempts - 1, 20));
        row.nextAttemptAt = new Date(Date.now() + backoff);
      }
      await manager.getRepository(BillingNoticeIntent).save(row);
      this.logger.log('Settled durable billing notice as ' + row.state + ' for org ' + row.organizationId);
    });
  }

  private finish(row: BillingNoticeIntent, state: BillingNoticeState, reason: BillingNoticeReason | null): void {
    row.state = state; row.lastReason = reason; row.attemptToken = null; row.completedAt = new Date();
    this.logger.log('Prepared durable billing notice terminal state ' + state + ' for org ' + row.organizationId);
  }
  private interval(): number { return this.config.get('BILLING_NOTICE_INTERVAL_MS', { infer: true }); }
  private stop(): void { this.stopping = true; if (this.timer) clearInterval(this.timer); this.timer = null; }
  private failure(message: string): void { this.logger.error(message, new Error('Billing notice storage/delivery context').stack); }
}
