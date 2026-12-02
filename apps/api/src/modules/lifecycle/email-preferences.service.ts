import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  EmailPreferenceCategory,
  type EmailPreferenceState,
  type EmailPreferences,
  type UpdateEmailPreferencesInput,
} from '@vewport/shared-types';
import { User } from '../users/entities/user.entity';

const DAY_MS = 24 * 60 * 60 * 1000;
const ALL_CATEGORIES: EmailPreferenceCategory[] = [
  EmailPreferenceCategory.PRODUCT,
  EmailPreferenceCategory.LIFECYCLE,
  EmailPreferenceCategory.REFERRAL,
];

/**
 * Reads + writes a user's marketing-email preferences. Backs the in-app
 * preference center and the public one-click unsubscribe. Toggling any category
 * on (or adjusting prefs) counts as an explicit opt-in (stamps consent + clears
 * a prior unsubscribe); "unsubscribe all" supersedes everything.
 */
@Injectable()
export class EmailPreferencesService {
  private readonly logger = new Logger(EmailPreferencesService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  async getState(userId: string): Promise<EmailPreferenceState> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    return this.toState(user);
  }

  async update(
    userId: string,
    input: UpdateEmailPreferencesInput,
  ): Promise<EmailPreferenceState> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (input.unsubscribeAll === true) {
      user.marketingUnsubscribedAt = new Date();
      this.logger.log(`User ${userId} unsubscribed from all marketing email`);
    } else {
      // Any engagement with the preference center that isn't a full opt-out is
      // an opt-in signal: stamp consent if missing and clear a prior unsubscribe.
      if (!user.marketingConsentAt) {
        user.marketingConsentAt = new Date();
        user.marketingConsentSource = 'preference_center';
      }
      user.marketingUnsubscribedAt = null;

      if (input.categories) {
        const prefs: EmailPreferences = { ...(user.emailPrefs ?? {}) };
        for (const category of ALL_CATEGORIES) {
          const value = input.categories[category];
          if (typeof value === 'boolean') prefs[category] = value;
        }
        user.emailPrefs = prefs;
      }

      if (typeof input.pauseDays === 'number') {
        user.lifecycleEmailPausedUntil =
          input.pauseDays > 0
            ? new Date(Date.now() + input.pauseDays * DAY_MS)
            : null;
      }
    }

    await this.userRepo.save(user);
    return this.toState(user);
  }

  /** Apply a verified one-click unsubscribe (all marketing, or one category). */
  async applyUnsubscribe(userId: string, category: string): Promise<void> {
    const user = await this.userRepo.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    if (category === 'all' || !this.isCategory(category)) {
      user.marketingUnsubscribedAt = new Date();
    } else {
      const prefs: EmailPreferences = { ...(user.emailPrefs ?? {}) };
      prefs[category] = false;
      user.emailPrefs = prefs;
    }
    await this.userRepo.save(user);
    this.logger.log(`User ${userId} unsubscribed via one-click (category=${category})`);
  }

  private isCategory(value: string): value is EmailPreferenceCategory {
    return (ALL_CATEGORIES as string[]).includes(value);
  }

  private toState(user: User): EmailPreferenceState {
    const prefs = user.emailPrefs ?? {};
    const categories = {} as Record<EmailPreferenceCategory, boolean>;
    for (const category of ALL_CATEGORIES) {
      // On unless explicitly turned off.
      categories[category] = prefs[category] !== false;
    }
    return {
      marketingConsent: user.marketingConsentAt !== null && user.marketingUnsubscribedAt === null,
      marketingConsentAt: user.marketingConsentAt?.toISOString() ?? null,
      marketingConsentSource: user.marketingConsentSource,
      unsubscribedAt: user.marketingUnsubscribedAt?.toISOString() ?? null,
      pausedUntil: user.lifecycleEmailPausedUntil?.toISOString() ?? null,
      categories,
    };
  }
}
