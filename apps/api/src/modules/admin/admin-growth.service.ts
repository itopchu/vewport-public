import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import { OrgPlan } from '@vewport/shared-types';
import type {
  AdminGrowthFunnel,
  GrowthFreeVsPaidByChannel,
  GrowthSignupsByChannel,
} from '@vewport/shared-types';
import { Organization } from '../organizations/entities/organization.entity';
import { PlayEventEntity } from '../analytics/entities/play-event.entity';

/** The literal channel label used when an org carries no `utm_source`. */
const DIRECT_CHANNEL = 'direct';

/** Trailing window (days) for the weekly-active-fleets north-star metric. */
const WEEKLY_ACTIVE_WINDOW_DAYS = 7;

/** Raw row shape for the signups-by-channel aggregation. */
interface ChannelCountRow {
  source: string;
  count: string;
}

/** Raw row shape for the per-channel, per-plan aggregation. */
interface ChannelPlanCountRow {
  source: string;
  plan: string;
  count: string;
}

/**
 * Read-only platform Growth roll-ups for the owner admin console.
 *
 * Aggregates acquisition (signups by first-touch channel), activation (orgs
 * past the `activation_milestone_at` milestone), and the north-star
 * weekly-active-fleets metric (distinct orgs that played content in the
 * trailing 7 days). Platform-level — NOT org-scoped; the single endpoint that
 * consumes it is gated by `SystemRoleGuard` (SUPER_ADMIN only).
 *
 * The aggregations use the repository query builder with literal snake_case
 * column references (raw SQL is appropriate for a cross-org GROUP BY here).
 */
@Injectable()
export class AdminGrowthService {
  private readonly logger = new Logger(AdminGrowthService.name);

  constructor(
    @InjectRepository(Organization)
    private readonly organizationRepo: Repository<Organization>,
    @InjectRepository(PlayEventEntity)
    private readonly playEventRepo: Repository<PlayEventEntity>,
  ) {}

  /**
   * Compute the full Growth funnel in one call. Each sub-aggregation is
   * independent, so they run in parallel; any DB failure surfaces as a 500
   * (the caller is a privileged admin, so the raw failure is logged and a
   * generic message is returned).
   */
  async getFunnel(): Promise<AdminGrowthFunnel> {
    try {
      const [
        signupsByChannel,
        activation,
        weeklyActiveFleets,
        freeVsPaidByChannel,
      ] = await Promise.all([
        this.signupsByChannel(),
        this.activation(),
        this.weeklyActiveFleets(),
        this.freeVsPaidByChannel(),
      ]);

      return {
        signupsByChannel,
        activation,
        weeklyActiveFleets,
        freeVsPaidByChannel,
        generatedAt: new Date().toISOString(),
      };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to compute admin growth funnel: ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to compute growth funnel');
    }
  }

  /**
   * Signups grouped by first-touch `utm_source`, busiest channel first.
   * Orgs with no attribution fold into the literal `'direct'` bucket.
   */
  private async signupsByChannel(): Promise<GrowthSignupsByChannel[]> {
    const rows = (await this.organizationRepo
      .createQueryBuilder('o')
      .select("COALESCE(o.attribution->>'utm_source', :direct)", 'source')
      .addSelect('COUNT(*)', 'count')
      .setParameter('direct', DIRECT_CHANNEL)
      .groupBy('1')
      .orderBy('2', 'DESC')
      .getRawMany()) as ChannelCountRow[];

    return rows.map((r) => ({
      source: r.source,
      count: Number(r.count),
    }));
  }

  /**
   * Activation roll-up: total orgs, orgs past the activation milestone, and
   * the rounded activation-rate percentage.
   */
  private async activation(): Promise<AdminGrowthFunnel['activation']> {
    // The reserved platform org (ADR 186) is infrastructure, not a signup — it
    // would otherwise sit in the denominator forever as an org that can never
    // activate. It has no `activationMilestoneAt`, so only the total needs it.
    const [totalOrgs, activatedOrgs] = await Promise.all([
      this.organizationRepo.count({ where: { isPlatform: false } }),
      this.organizationRepo.count({
        where: { isPlatform: false, activationMilestoneAt: Not(IsNull()) },
      }),
    ]);

    const activationRate =
      totalOrgs === 0 ? 0 : Math.round((activatedOrgs / totalOrgs) * 100);

    return { totalOrgs, activatedOrgs, activationRate };
  }

  /**
   * North-star: distinct organizations with at least one play event in the
   * trailing {@link WEEKLY_ACTIVE_WINDOW_DAYS} days.
   */
  private async weeklyActiveFleets(): Promise<number> {
    const cutoff = new Date(
      Date.now() - WEEKLY_ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );

    const count = await this.playEventRepo
      .createQueryBuilder('pe')
      .select('COUNT(DISTINCT pe.organizationId)', 'count')
      .where('pe.startedAt >= :cutoff', { cutoff })
      .getRawOne<{ count: string }>();

    return Number(count?.count ?? 0);
  }

  /**
   * Free-vs-paid split per acquisition channel. A single grouped query over
   * `(source, plan)` is folded in JS into one row per source, with everything
   * that is not {@link OrgPlan.FREE} counted as paid.
   */
  private async freeVsPaidByChannel(): Promise<GrowthFreeVsPaidByChannel[]> {
    const rows = (await this.organizationRepo
      .createQueryBuilder('o')
      .select("COALESCE(o.attribution->>'utm_source', :direct)", 'source')
      .addSelect('o.plan', 'plan')
      .addSelect('COUNT(*)', 'count')
      .setParameter('direct', DIRECT_CHANNEL)
      .groupBy('1')
      .addGroupBy('o.plan')
      .getRawMany()) as ChannelPlanCountRow[];

    const bySource = new Map<string, GrowthFreeVsPaidByChannel>();
    for (const row of rows) {
      const n = Number(row.count);
      const existing =
        bySource.get(row.source) ??
        ({ source: row.source, free: 0, paid: 0, total: 0 } as GrowthFreeVsPaidByChannel);
      if (row.plan === OrgPlan.FREE) {
        existing.free += n;
      } else {
        existing.paid += n;
      }
      existing.total += n;
      bySource.set(row.source, existing);
    }

    return Array.from(bySource.values()).sort((a, b) => b.total - a.total);
  }
}
