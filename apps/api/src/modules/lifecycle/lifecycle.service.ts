import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailPreferenceCategory } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { MailService, type BoundedMailOptions } from '../../mail/mail.service';
import { User } from '../users/entities/user.entity';
import { LifecycleConsentService } from './lifecycle-consent.service';
import { UnsubscribeService } from './unsubscribe.service';
import type { EmailContext, RenderedEmail } from './email-templates';

/** One lifecycle campaign's metadata. */
export interface Campaign {
  key: string;
  category: EmailPreferenceCategory;
  /**
   * Account-status campaigns (welcome, free-period countdown, post-expiry
   * win-back) are TRANSACTIONAL: they bypass the marketing consent gate + the
   * frequency cap, exactly like the existing retention reminders, because the
   * user needs to know about their own account. Marketing campaigns (dormant
   * re-engagement, tips) require opt-in.
   */
  transactional: boolean;
}

export interface LifecycleDeliveryOutcome {
  status: 'accepted' | 'already-sent' | 'suppressed' | 'failed' | 'uncertain' | 'aborted';
  closed: boolean;
}

export const CAMPAIGNS = {
  WELCOME: { key: 'welcome_d0', category: EmailPreferenceCategory.LIFECYCLE, transactional: true },
  FREE_COUNTDOWN_30: { key: 'free_countdown_30', category: EmailPreferenceCategory.LIFECYCLE, transactional: true },
  FREE_COUNTDOWN_14: { key: 'free_countdown_14', category: EmailPreferenceCategory.LIFECYCLE, transactional: true },
  FREE_COUNTDOWN_3: { key: 'free_countdown_3', category: EmailPreferenceCategory.LIFECYCLE, transactional: true },
  WINBACK: { key: 'winback_post_expiry', category: EmailPreferenceCategory.LIFECYCLE, transactional: true },
  DORMANT: { key: 'dormant_checkin', category: EmailPreferenceCategory.LIFECYCLE, transactional: false },
} as const satisfies Record<string, Campaign>;

/**
 * The gated send path every lifecycle email passes through. Enforces the
 * consent gate (marketing only), the frequency cap (marketing only), and
 * fire-once via the ledger; attaches List-Unsubscribe headers to marketing
 * sends. Mirrors the retention service's "best-effort email, never abort"
 * stance — a send failure is logged, never thrown to a sweep.
 */
@Injectable()
export class LifecycleService {
  private readonly logger = new Logger(LifecycleService.name);
  private readonly appUrl: string;

  constructor(
    private readonly config: ConfigService<EnvConfig, true>,
    private readonly mail: MailService,
    private readonly consent: LifecycleConsentService,
    private readonly unsub: UnsubscribeService,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true });
  }

  /** Build the template context shared by every campaign for a recipient. */
  buildContext(user: User, extras: Partial<EmailContext> = {}): EmailContext {
    return {
      firstName: user.firstName || 'there',
      appUrl: this.appUrl,
      manageUrl: `${this.appUrl}/settings#alerts`,
      unsubscribeUrl: this.unsub.buildUrl(user.id),
      ...extras,
    };
  }

  /**
   * Attempt one campaign send to one user. Returns true only if an email was
   * actually dispatched. Skips silently (returns false) when gated out, capped,
   * or already sent.
   */
  async send(
    user: User,
    campaign: Campaign,
    rendered: RenderedEmail,
  ): Promise<boolean> {
    if (!user.email) return false;

    if (!campaign.transactional) {
      if (!this.consent.canSendMarketing(user, campaign.category)) return false;
      if (await this.consent.hasRecentSend(user.id)) return false;
    }
    if (await this.consent.alreadySent(user.id, campaign.key)) return false;

    try {
      await this.mail.send({
        to: user.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        // Marketing email must carry List-Unsubscribe; transactional account
        // notices don't (they aren't unsubscribable), matching email norms.
        headers: campaign.transactional
          ? undefined
          : this.unsub.buildHeaders(user.id),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `lifecycle send ${campaign.key} to ${user.email} failed: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }

    // Record only after a successful dispatch so a failed send retries next
    // sweep. The unique (user, campaign) ledger index makes this fire-once.
    await this.consent.recordSend(user.id, campaign.key);
    this.logger.log(`lifecycle sent ${campaign.key} to user ${user.id}`);
    return true;
  }

  /** One bounded attempt for a durable caller; legacy send behavior is unchanged. */
  async sendDetailed(user: User, campaign: Campaign, rendered: RenderedEmail,
    options: BoundedMailOptions): Promise<LifecycleDeliveryOutcome> {
    let transportStarted = false;
    try {
      if (!user.email || user.deletedAt || user.disabledAt) return { status: 'suppressed', closed: true };
      if (!campaign.transactional && (!this.consent.canSendMarketing(user, campaign.category)
        || await this.consent.hasRecentSend(user.id))) return { status: 'suppressed', closed: true };
      if (await this.consent.alreadySent(user.id, campaign.key)) return { status: 'already-sent', closed: true };
      if (options.signal.aborted) return { status: 'aborted', closed: true };
      transportStarted = true;
      const result = await this.mail.sendOnce({ to: user.email, subject: rendered.subject, text: rendered.text,
        html: rendered.html, headers: campaign.transactional ? undefined : this.unsub.buildHeaders(user.id) }, options);
      if (result.status !== 'accepted' || !result.closed) return result;
      try {
        await this.consent.recordSend(user.id, campaign.key);
      } catch {
        this.logger.error('Durable lifecycle ledger failed after mail acceptance', new Error('Lifecycle ledger persistence context').stack);
        return { status: 'uncertain', closed: true };
      }
      this.logger.log('Durable lifecycle delivery accepted for user ' + user.id);
      return { status: 'accepted', closed: true };
    } catch {
      this.logger.error('Durable lifecycle preparation failed', new Error('Lifecycle preparation context').stack);
      return transportStarted ? { status: 'uncertain', closed: false } : { status: 'failed', closed: true };
    }
  }
}
