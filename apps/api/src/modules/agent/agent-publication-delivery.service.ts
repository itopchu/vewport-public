import { Injectable, Logger, NotFoundException, OnApplicationShutdown, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { DataSource, LessThanOrEqual, type EntityManager } from 'typeorm';
import type { AgentPublicationDeliveryReason } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { Organization } from '../organizations/entities/organization.entity';
import { Screen } from '../screens/entities/screen.entity';
import { ScreensService } from '../screens/screens.service';
import { AgentOperation } from './entities/agent-operation.entity';
import { AgentPublicationDelivery } from './entities/agent-publication-delivery.entity';

interface DeliveryAttempt { orgId: string; operationId: string; screenId: string; token: string }
type RelayOutcome = 'notified' | 'target-unavailable' | 'relay-unavailable';
interface ActiveRelay { controller: AbortController; settled: Promise<void> }

/** SQL owns retries; notification is a fresh config nudge, never an assignment or playback acknowledgement. */
@Injectable()
export class AgentPublicationDeliveryService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AgentPublicationDeliveryService.name);
  private timer: NodeJS.Timeout | null = null;
  private activeSweep: Promise<number> | null = null;
  private activeRelay: ActiveRelay | null = null;
  private stopping = false;

  constructor(
    private readonly source: DataSource,
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly screens: ScreensService,
  ) {}

  onModuleInit(): void {
    if (this.stopping || this.timer || !this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) return;
    const tick = (): void => { void this.sweep().catch(() => this.logFailure('Publication delivery sweep failed')); };
    this.timer = setInterval(tick, this.config.get('AGENT_PUBLICATION_DELIVERY_INTERVAL_MS', { infer: true }));
    this.timer.unref();
    tick();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stop();
    this.activeRelay?.controller.abort();
    const waits: Promise<unknown>[] = [];
    if (this.activeRelay) waits.push(this.activeRelay.settled);
    if (this.activeSweep) waits.push(this.activeSweep.catch(() => undefined));
    const timeout = 2 * this.config.get('AGENT_PUBLICATION_DELIVERY_IO_TIMEOUT_MS', { infer: true });
    if (!await this.confirmSettlement(Promise.all(waits), timeout)) {
      this.logFailure('Publication delivery shutdown closure is unconfirmed');
      throw new ServiceUnavailableException('Publication delivery shutdown closure is unconfirmed');
    }
  }

  sweep(): Promise<number> {
    if (this.stopping || this.activeSweep) return Promise.resolve(0);
    const work = this.runSweep();
    this.activeSweep = work;
    return work.finally(() => { if (this.activeSweep === work) this.activeSweep = null; });
  }

  private async runSweep(): Promise<number> {
    try {
      // Only bounded system discovery crosses tenants. All following reads and
      // writes retain the selected tenant and exact original operation identity.
      const rows = await this.source.getRepository(AgentPublicationDelivery).find({
        where: { state: 'pending', nextAttemptAt: LessThanOrEqual(new Date()) },
        select: { organizationId: true, operationId: true },
        order: { nextAttemptAt: 'ASC', operationId: 'ASC' },
        take: this.config.get('AGENT_PUBLICATION_DELIVERY_BATCH_SIZE', { infer: true }),
      });
      let attempts = 0;
      for (const candidate of rows) {
        if (this.stopping) break;
        try {
          const attempt = await this.claim(candidate.organizationId, candidate.operationId);
          if (!attempt || this.stopping) continue;
          attempts++;
          const outcome = await this.notify(attempt);
          await this.settle(attempt, outcome);
        } catch {
          this.logFailure('Publication delivery checkpoint failed; durable ownership retained');
        }
      }
      return attempts;
    } catch {
      this.logFailure('Publication delivery discovery failed');
      throw new ServiceUnavailableException('Publication delivery discovery is unavailable');
    }
  }

  private async lockedRows(manager: EntityManager, orgId: string, operationId: string) {
    // Match execution/pruning order. Skip contended rows rather than queueing a
    // worker behind an active business transaction while holding later locks.
    const org = await manager.getRepository(Organization).findOne({
      where: { id: orgId }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
    });
    if (!org) return null;
    const operation = await manager.getRepository(AgentOperation).findOne({
      where: { id: operationId, organizationId: orgId }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
    });
    // A missing operation is impossible with the deferred retention FK. A
    // contended one must not be mistaken for a malformed committed operation.
    if (!operation) return null;
    const row = await manager.getRepository(AgentPublicationDelivery).findOne({
      where: { organizationId: orgId, operationId }, lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
    });
    return row ? { org, operation, row } : null;
  }

  private async claim(orgId: string, operationId: string): Promise<DeliveryAttempt | null> {
    return this.source.transaction(async manager => {
      const locked = await this.lockedRows(manager, orgId, operationId);
      if (!locked) return null;
      const { org, operation, row } = locked;
      if (this.stopping || row.state !== 'pending' || row.nextAttemptAt.getTime() > Date.now()) return null;
      const repo = manager.getRepository(AgentPublicationDelivery);
      const interval = this.config.get('AGENT_PUBLICATION_DELIVERY_INTERVAL_MS', { infer: true });
      if (org.suspendedAt) {
        row.attemptToken = null;
        row.lastReason = 'workspace-unavailable';
        row.nextAttemptAt = new Date(Date.now() + interval);
        await repo.save(row);
        this.logger.log('Deferred publication delivery for suspended workspace');
        return null;
      }
      let reason: AgentPublicationDeliveryReason | null = null;
      const binding = operation.action === 'publish' && operation.result?.kind === 'publication' ? operation.result.publication
        : operation.action === 'restore' && operation.result?.kind === 'restore' ? operation.result.restore : null;
      if (!operation.completedAt || operation.cancelledAt || !binding || binding.state !== 'committed'
        || binding.deliveryIntentId !== operationId || binding.screenId !== row.screenId) {
        reason = 'relay-unavailable';
      } else if (row.attempts >= this.config.get('AGENT_PUBLICATION_DELIVERY_MAX_ATTEMPTS', { infer: true })) {
        reason = 'attempt-limit';
      } else {
        const screen = await manager.getRepository(Screen).findOne({
          where: { id: row.screenId, organizationId: orgId }, select: { id: true },
        });
        // Disabled/moderated targets still need their authoritative blackout
        // config. Only absence blocks; no enabled/moderation filter belongs here.
        if (!screen) reason = 'target-unavailable';
      }
      if (reason) {
        row.state = 'blocked'; row.lastReason = reason; row.attemptToken = null;
        row.nextAttemptAt = new Date(Date.now() + interval);
        await repo.save(row);
        this.logger.log('Blocked publication delivery with reason ' + reason);
        return null;
      }
      if (this.stopping) return null;
      row.attempts++;
      row.attemptToken = randomUUID();
      row.lastReason = null;
      const timeout = this.config.get('AGENT_PUBLICATION_DELIVERY_IO_TIMEOUT_MS', { infer: true });
      row.nextAttemptAt = new Date(Date.now() + interval + 2 * timeout);
      await repo.save(row); // Commit the bounded lease before any relay I/O.
      this.logger.log('Claimed publication delivery attempt');
      return { orgId, operationId, screenId: row.screenId, token: row.attemptToken };
    });
  }

  private async settle(attempt: DeliveryAttempt, outcome: RelayOutcome): Promise<void> {
    await this.source.transaction(async manager => {
      const locked = await this.lockedRows(manager, attempt.orgId, attempt.operationId);
      if (!locked || locked.row.state !== 'pending' || locked.row.attemptToken !== attempt.token) return;
      const { row } = locked;
      row.attemptToken = null;
      if (outcome === 'notified') {
        row.state = 'notified'; row.notifiedAt = new Date(); row.lastReason = null;
      } else {
        const exhausted = row.attempts >= this.config.get('AGENT_PUBLICATION_DELIVERY_MAX_ATTEMPTS', { infer: true });
        row.state = outcome === 'target-unavailable' || exhausted ? 'blocked' : 'pending';
        row.lastReason = outcome === 'target-unavailable' ? 'target-unavailable' : exhausted ? 'attempt-limit' : 'relay-unavailable';
        const delay = Math.min(this.config.get('AGENT_PUBLICATION_DELIVERY_RETRY_MAX_MS', { infer: true }),
          this.config.get('AGENT_PUBLICATION_DELIVERY_RETRY_BASE_MS', { infer: true }) * 2 ** Math.min(20, Math.max(0, row.attempts - 1)));
        row.nextAttemptAt = new Date(Date.now() + delay);
      }
      await manager.getRepository(AgentPublicationDelivery).save(row);
      this.logger.log('Publication delivery settled as ' + row.state);
    });
  }

  private async notify(attempt: DeliveryAttempt): Promise<RelayOutcome> {
    if (this.stopping) return 'relay-unavailable';
    const timeout = this.config.get('AGENT_PUBLICATION_DELIVERY_IO_TIMEOUT_MS', { infer: true });
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const work = Promise.resolve().then(() => {
      if (controller.signal.aborted || this.stopping) throw new Error('Publication relay stopped before I/O');
      return this.screens.notifyCommittedPublication(attempt.orgId, attempt.screenId, controller.signal);
    }).then<RelayOutcome, RelayOutcome>(
      () => controller.signal.aborted || this.stopping ? 'relay-unavailable' : 'notified',
      (error: unknown) => {
        if (!controller.signal.aborted) this.logFailure('Publication config relay failed');
        return !controller.signal.aborted && error instanceof NotFoundException ? 'target-unavailable' : 'relay-unavailable';
      },
    );
    const active: ActiveRelay = { controller, settled: work.then(() => undefined) };
    this.activeRelay = active;
    try {
      const deadline = new Promise<RelayOutcome>(resolve => {
        timer = setTimeout(() => {
          controller.abort(); this.logFailure('Publication config relay deadline exceeded'); resolve('relay-unavailable');
        }, timeout);
        timer.unref();
      });
      const outcome = await Promise.race([work, deadline]);
      if (timer) clearTimeout(timer);
      if (!await this.confirmSettlement(active.settled, timeout)) {
        controller.abort(); this.stop();
        this.logFailure('Publication relay closure is unconfirmed; new attempts stopped');
        throw new ServiceUnavailableException('Publication relay closure is unconfirmed');
      }
      return outcome;
    } finally {
      if (timer) clearTimeout(timer);
      // Even an unconfirmed late continuation receives an aborted signal. The
      // strict ScreensService relay owns checks after each await before emit.
      controller.abort();
      void active.settled.then(() => { if (this.activeRelay === active) this.activeRelay = null; });
    }
  }

  private async confirmSettlement(work: Promise<unknown>, timeout: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([work.then(() => true, () => true), new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), timeout); timer.unref();
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }
  private stop(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  private logFailure(message: string): void { this.logger.error(message, new Error(message).stack); }
}
