import { createHash } from 'crypto';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { AlertScope, AlertSource } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { REDIS_CLIENT } from '../../redis/redis.constants';
import { AlertsService } from './alerts.service';
import { fetchCapAlerts, type CapAlert } from './cap-parser';

/**
 * P2c — CAP/IPAWS ingestion poller (DARK by default).
 *
 * When `CAP_FEED_URL` AND `CAP_TARGET_ORG_ID` are both configured, polls the
 * feed every `CAP_POLL_INTERVAL_MS` and auto-fires an org-level Emergency Alert
 * (scope ALL) for each NEW matching alert, REUSING `AlertsService.broadcast` —
 * so a CAP-triggered takeover is identical to an operator one (same priority-0
 * override, same REALTIME fan-out, same auto-restore). Unconfigured ⇒ the timer
 * never arms: a clean no-op, mirroring the Stripe / Zoho / Canva dark posture.
 *
 * De-dup is via Redis (`SET key 1 EX 86400 NX` per feed+alert id) so the same
 * CAP alert never re-fires once it has BROADCAST. A broadcast REFUSED before
 * anything was persisted (a 4xx from `broadcast()` — zero targets, bad
 * content, unknown template) releases its claim so the next poll retries
 * instead of permanently swallowing the alert; an unknown/5xx failure KEEPS
 * the claim, because `broadcast()` persists the ACTIVE alert row before the
 * per-screen fan-out — releasing there could double-fire the same CAP alert
 * (SEEN_TTL expiry remains the eventual backstop). At most
 * {@link MAX_FIRE_PER_POLL} new alerts fire per poll to avoid a storm if the
 * feed has a large backlog.
 *
 * Lifecycle mirrors `ScheduleTickerService`: a `setInterval` armed on
 * bootstrap, cleared on shutdown.
 */
const MAX_FIRE_PER_POLL = 5;
const SEEN_TTL_SEC = 24 * 60 * 60;

@Injectable()
export class CapPollerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(CapPollerService.name);
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private readonly feedUrl: string | undefined;
  private readonly targetOrgId: string | undefined;
  private readonly intervalMs: number;
  private readonly durationSec: number;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly alerts: AlertsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.feedUrl = this.config.get('CAP_FEED_URL', { infer: true });
    this.targetOrgId = this.config.get('CAP_TARGET_ORG_ID', { infer: true });
    this.intervalMs = this.config.get('CAP_POLL_INTERVAL_MS', { infer: true });
    this.durationSec = this.config.get('CAP_DEFAULT_DURATION_SEC', {
      infer: true,
    });
  }

  /** True only when the poller is fully configured (dark otherwise). */
  isEnabled(): boolean {
    return Boolean(this.feedUrl && this.targetOrgId);
  }

  onApplicationBootstrap(): void {
    // Role gating (idle-load reduction, 2026-07-21): even a fully-configured
    // poller must not run a duplicate copy in a secondary full-app container.
    if (!this.config.get('BACKGROUND_SCHEDULERS_ENABLED', { infer: true })) {
      this.logger.log(
        'CAP poller not armed (BACKGROUND_SCHEDULERS_ENABLED=false)',
      );
      return;
    }
    if (!this.isEnabled()) {
      this.logger.log(
        'CAP poller DARK (CAP_FEED_URL / CAP_TARGET_ORG_ID unset) — no-op',
      );
      return;
    }
    this.logger.log(
      'CAP poller armed: feed=' + String(this.feedUrl) +
        ' org=' + String(this.targetOrgId) +
        ' interval=' + String(this.intervalMs) + 'ms',
    );
    this.timer = setInterval(() => {
      void this.pollSafe();
    }, this.intervalMs);
    // Kick an immediate poll shortly after boot.
    setTimeout(() => {
      void this.pollSafe();
    }, 1000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async pollSafe(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.pollOnce();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error('CAP poll failed: ' + err.message, err.stack);
    } finally {
      this.polling = false;
    }
  }

  /**
   * Fetch the feed and fire any NEW alerts. Returns the number fired. Exposed
   * (and overridable in tests via `parse`) so the trigger logic is unit-testable
   * without a live feed.
   */
  async pollOnce(
    parse: (url: string) => Promise<CapAlert[]> = fetchCapAlerts,
  ): Promise<number> {
    if (!this.feedUrl || !this.targetOrgId) return 0;
    const alerts = await parse(this.feedUrl);
    let fired = 0;
    for (const a of alerts) {
      if (fired >= MAX_FIRE_PER_POLL) {
        this.logger.warn(
          'CAP poll hit the per-poll fire cap (' + String(MAX_FIRE_PER_POLL) +
            '); remaining new alerts deferred to the next poll',
        );
        break;
      }
      const seenKey =
        'cap:seen:' +
        createHash('sha1').update(this.feedUrl + '|' + a.id).digest('hex');
      const isNew = await this.redis.set(seenKey, '1', 'EX', SEEN_TTL_SEC, 'NX');
      if (isNew === null) continue; // already fired for this alert id

      try {
        await this.alerts.broadcast(
          this.targetOrgId,
          {
            scope: AlertScope.ALL,
            message: a.message.slice(0, 600),
            title: a.title.slice(0, 200),
            severity: a.severity,
            durationSec: this.durationSec,
            autoRestore: true,
          },
          { userId: null, label: 'CAP feed' },
          AlertSource.CAP,
        );
        fired += 1;
        this.logger.log(
          'CAP auto-fired "' + a.title + '" (' + a.severity + ') to org ' +
            this.targetOrgId,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'CAP alert "' + a.title + '" did not broadcast (org ' +
            this.targetOrgId + '): ' + err.message,
        );
        // Release the NX claim ONLY when broadcast() refused before
        // persisting anything (4xx: zero targets, invalid content) — that is
        // the case that would otherwise permanently swallow a real feed
        // alert. A DB/unknown failure may have landed AFTER the ACTIVE alert
        // row was saved (the per-screen fan-out follows the save), so the
        // claim is kept there to avoid double-firing; SEEN_TTL_SEC expiry is
        // the eventual backstop. The DEL itself is best-effort.
        const refusedBeforePersist =
          error instanceof HttpException && error.getStatus() < 500;
        if (refusedBeforePersist) {
          try {
            await this.redis.del(seenKey);
          } catch (delError: unknown) {
            const delErr =
              delError instanceof Error
                ? delError
                : new Error(String(delError));
            this.logger.warn(
              'CAP seen-key release failed (' + seenKey + '): ' +
                delErr.message,
            );
          }
        }
      }
    }
    return fired;
  }
}
