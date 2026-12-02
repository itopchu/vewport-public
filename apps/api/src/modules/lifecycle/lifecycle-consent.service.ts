import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThan, QueryFailedError, Repository } from 'typeorm';
import { EmailPreferenceCategory } from '@vewport/shared-types';
import { User } from '../users/entities/user.entity';
import { LifecycleSend } from './entities/lifecycle-send.entity';

/** Default minimum gap between two MARKETING lifecycle emails to one user. */
export const FREQUENCY_CAP_MS = 72 * 60 * 60 * 1000;

/**
 * The single gate every lifecycle send must pass. Encodes the "nice & easy"
 * doctrine in one place:
 *  - MARKETING email requires explicit opt-in, no hard unsubscribe, not paused,
 *    and the relevant category enabled — AND respects a 72h frequency cap.
 *  - TRANSACTIONAL/account-status email (verification-adjacent, billing/free-
 *    period status, win-back about content safety) bypasses the marketing gate
 *    and the frequency cap, exactly like the existing retention reminders.
 *  - Either way, `recordSend` enforces fire-once via the unique
 *    (user_id, campaign_key) ledger index.
 */
@Injectable()
export class LifecycleConsentService {
  private readonly logger = new Logger(LifecycleConsentService.name);

  constructor(
    @InjectRepository(LifecycleSend)
    private readonly sends: Repository<LifecycleSend>,
  ) {}

  /** May we send a MARKETING email in `category` to this user right now? */
  canSendMarketing(user: User, category: EmailPreferenceCategory): boolean {
    if (user.marketingUnsubscribedAt) return false;
    if (!user.marketingConsentAt) return false;
    if (
      user.lifecycleEmailPausedUntil &&
      user.lifecycleEmailPausedUntil.getTime() > Date.now()
    ) {
      return false;
    }
    // Categories default ON once consented; only an explicit `false` disables.
    return user.emailPrefs?.[category] !== false;
  }

  /** True if a lifecycle email was sent to this user within the cap window. */
  async hasRecentSend(
    userId: string,
    withinMs: number = FREQUENCY_CAP_MS,
    now: Date = new Date(),
  ): Promise<boolean> {
    const since = new Date(now.getTime() - withinMs);
    const count = await this.sends.count({
      where: { userId, sentAt: MoreThan(since) },
    });
    return count > 0;
  }

  /** Has this exact campaign already gone to this user (fire-once)? */
  async alreadySent(userId: string, campaignKey: string): Promise<boolean> {
    const count = await this.sends.count({ where: { userId, campaignKey } });
    return count > 0;
  }

  /**
   * Record a send. Returns true if this is the first time (row inserted), false
   * if the unique (user_id, campaign_key) index already had it — the fire-once
   * guarantee, mirroring the billing-webhook dedup pattern.
   */
  async recordSend(userId: string, campaignKey: string): Promise<boolean> {
    try {
      await this.sends.insert({ userId, campaignKey, channel: 'email' });
      return true;
    } catch (error: unknown) {
      if (
        error instanceof QueryFailedError &&
        /duplicate|unique/i.test(error.message)
      ) {
        return false;
      }
      throw error;
    }
  }
}
