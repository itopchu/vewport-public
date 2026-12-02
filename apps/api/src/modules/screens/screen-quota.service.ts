import {
  ForbiddenException,
  Injectable,
  Logger,

  Inject, Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Not, Repository } from 'typeorm';
import {
  PLAN_LIMIT_ERROR_CODE,
  type PlanLimitError,
} from '@vewport/shared-types';
import {
  Organization,
} from '../organizations/entities/organization.entity';
import { effectiveScreenLimit } from '../organizations/organizations.service';
import {
  nextTierFor,
  toBillingPlan,
} from '../../common/guards/plan-limit.util';
import { Screen } from './entities/screen.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

/**
 * SINGLE source of truth for an org's "paired display" quota usage.
 *
 * The screen cap (`effectiveScreenLimit`) no longer counts created screens — it
 * counts PAIRED / ACTIVE displays. A display holds a quota slot the instant a
 * device token is minted onto it and keeps the slot until the token is released
 * (unlock / release / over-quota disable). Creating unpaired drafts is FREE; the
 * cap is enforced at PAIR / BIND time only (see the four token-mint paths in
 * {@link ScreensService} and the player-api `pair()` controller).
 *
 * THE PAIRED PREDICATE (canonical — every other count/usage site must match):
 *   - Screens:  is_sample = false AND token_hash IS NOT NULL.
 *               The DB CHECK CK_screens_no_token_without_owner guarantees a
 *               non-null token implies a non-null owner, so `token_hash` alone
 *               is sufficient. Status and `enabled` are DELIBERATELY excluded —
 *               a paired-but-offline-or-disabled screen still holds its slot.
 *               Since ADR 172 (adopt-on-pair) every token mint flips
 *               `is_sample` to false in the same save, so sample-with-token
 *               can only describe LEGACY rows minted before the rule; the
 *               `is_sample = false` term stays to keep those excluded exactly
 *               as they were when minted.
 *   - Tiles:    token_hash IS NOT NULL (video_wall_tiles has no `is_sample`
 *               column). All tiles are NULL today (wall-native pairing is
 *               Phase 3), so they contribute 0 now — but the count MUST include
 *               the tile table so Phase 3 inherits enforcement for free.
 *
 * Unified usage = pairedScreens + pairedTiles, compared to
 * `effectiveScreenLimit(org)`. This service exists as its own provider (rather
 * than a method on {@link ScreensService}) so the LimitsGuard can inject it
 * WITHOUT importing ScreensService — breaking the guard<->service cycle that
 * forced the historical dual-count drift.
 */
@Injectable()
export class ScreenQuotaService {
  private readonly logger = new Logger(ScreenQuotaService.name);

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(VideoWallTile)
    private readonly tileRepo: Repository<VideoWallTile>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  /**
   * The org's current PAIRED-display usage = paired non-sample screens + paired
   * video-wall tiles, scoped to `orgId`. Accepts an optional {@link EntityManager}
   * so it can run inside the same transaction (and under the same advisory lock)
   * as a token mint, eliminating the count→insert TOCTOU race.
   */
  async countPairedDisplays(
    orgId: string,
    manager?: EntityManager,
  ): Promise<number> {
    const screenRepo = manager
      ? manager.getRepository(Screen)
      : this.screenRepo;
    const tileRepo = manager
      ? manager.getRepository(VideoWallTile)
      : this.tileRepo;

    const [pairedScreens, pairedTiles] = await Promise.all([
      screenRepo.count({
        where: {
          organizationId: orgId,
          isSample: false,
          tokenHash: Not(IsNull()),
        },
      }),
      tileRepo.count({
        where: {
          organizationId: orgId,
          tokenHash: Not(IsNull()),
        },
      }),
    ]);

    return pairedScreens + pairedTiles;
  }

  /**
   * Gate a token mint against the paired-display cap. Call inside the SAME
   * transaction as the mint, immediately BEFORE stamping `tokenHash`, passing
   * the transactional `manager` so the count and the insert serialize behind one
   * per-org advisory lock.
   *
   * Takes the per-org `pg_advisory_xact_lock` in the SAME namespace ScreensService
   * derives for screen-create serialization, so a create and a pair on the same
   * org can never both read a count under the cap and then both mint. Enterprise
   * / unlimited plans (cap >= MAX_SAFE_INTEGER) short-circuit before any lock or
   * count — the unlimited plan never blocks a pair.
   *
   * On over-cap throws a {@link ForbiddenException} carrying the SAME structured
   * {@link PlanLimitError} payload the LimitsGuard emits for the `screens` kind,
   * so the dashboard's upgrade prompt fires identically whether the cap is hit at
   * the guard or here at the mint.
   */
  async assertCanPairWithinQuota(
    orgId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const org = await (manager
      ? manager.getRepository(Organization)
      : this.orgRepo
    ).findOne({ where: { id: orgId } });
    if (!org) {
      throw new ForbiddenException('Organization ' + orgId + ' not found');
    }

    const limit = effectiveScreenLimit(org, this.softwareRights);
    // Unlimited plan — never blocks, and never wastes a lock/count.
    if (limit >= Number.MAX_SAFE_INTEGER) {
      return;
    }

    // Serialize concurrent mints for this org behind the same advisory-lock
    // namespace ScreensService.create uses (0x5343524e = 'SCRN'), so the
    // count→mint window cannot race across two requests. Transaction-scoped:
    // Postgres releases it on commit/rollback; keyed on the org id so other
    // orgs never block. No-op (best-effort) when called outside a transaction.
    if (manager) {
      await manager.query(
        'SELECT pg_advisory_xact_lock($1, hashtext($2))',
        [ScreenQuotaService.SCREEN_PAIR_LOCK_NS, orgId],
      );
    }

    const current = await this.countPairedDisplays(orgId, manager);
    if (current >= limit) {
      const billingPlan = toBillingPlan(org.plan);
      const payload: PlanLimitError = {
        code: PLAN_LIMIT_ERROR_CODE,
        limit,
        current,
        plan: billingPlan,
        kind: 'screens',
        upgradePath: '/billing?suggested=' + nextTierFor(billingPlan),
      };
      this.logger.warn(
        'Org ' +
          orgId +
          ' blocked from pairing — paired displays at cap (' +
          current +
          '/' +
          limit +
          ', plan=' +
          org.plan +
          ', +' +
          (org.screenAddonQuantity ?? 0) +
          ' add-on)',
      );
      throw new ForbiddenException(payload);
    }
  }

  /**
   * Advisory-lock namespace for the per-org pair serialization. Equal to
   * `ScreensService.SCREEN_CREATE_LOCK_NS` (0x5343524e = 'SCRN') ON PURPOSE so a
   * create-path lock and a pair-path lock contend on the same key for the same
   * org. Duplicated as a constant here (rather than importing ScreensService) to
   * keep this service free of the guard<->service cycle.
   */
  private static readonly SCREEN_PAIR_LOCK_NS = 0x5343524e; // 'SCRN'
}
