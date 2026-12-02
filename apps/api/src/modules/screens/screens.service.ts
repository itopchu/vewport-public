import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import {
  In,
  IsNull,
  type EntityManager,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import {
  AlertContentKind,
  AlertStatus,
  AuditAction,
  KIOSK_CAPABILITY_KEYS,
  MEDIA_ERROR_CODES,
  OrgRole,
  ScheduleContentType,
  ScreenBulkAction,
  ScreenCommand,
  ScreenOrientation,
  ScreenStatus,
  SystemRole,
} from '@vewport/shared-types';
import type {
  AuditLogMetadata,
  AgentPublicationAutoWrapAdmission,
  BatchConfirmBindingItemResult,
  BatchConfirmBindingResult,
  BulkResult,
  DeviceAuthClaimableScreen,
  EditorEntityActor,
  EditorEntityKind,
  PaginatedResult,
  PairingVerification,
  PlayerPlayheadSample,
  PlaylistContentReason,
  ResolvedPlaylist,
  ScreenCapabilities,
  ScreenContentPayload,
  ScreenNowPlaying,
  ScreenStatsResult,
} from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { AuditLogService } from '../audit-log/audit-log.service';
import { isPublicUrl } from '../widgets/util/is-public-url';
import { assertHostResolvesPublic } from '../../common/net/assert-host-resolves-public';
import { describeBulkError, runBulk } from '../../common/utils/bulk-runner';
import { likeContains } from '../../common/util/like-escape';
import { Playlist } from '../playlists/entities/playlist.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { AlertBroadcast } from '../alerts/entities/alert-broadcast.entity';
import { OrganizationsService, effectiveLimitsFor } from '../organizations/organizations.service';
import { Organization } from '../organizations/entities/organization.entity';
import { Membership } from '../organizations/entities/membership.entity';
import { User } from '../users/entities/user.entity';
import { PairingService } from '../pairing/pairing.service';
import { PlayerConfigBuilder } from '../player-api/player-config.builder';
import { RecorderTokenService } from '../player-api/recorder-token.service';
import { PreviewRecordingsService } from '../preview-recordings/preview-recordings.service';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import {
  SCREEN_RECORDING_JOB_NAME,
  SCREEN_RECORDING_MAX_DURATION_SEC,
  SCREEN_RECORDING_MIN_DURATION_SEC,
  SCREEN_RECORDING_QUEUE,
  type ScreenRecordingJobData,
} from '../../workers/screen-recording.constants';
import {
  generateScreenToken,
  generateVerificationPhrase,
  hashToken,
} from '../../common/tokens/screen-token.util';
import type { PreviewRecording as PreviewRecordingDto } from '@vewport/shared-types';
import type { PairResponseDto } from '../player-api/dto/pair-response.dto';
import { CreateScreenDto } from './dto/create-screen.dto';
import { ListScreensQueryDto } from './dto/list-screens-query.dto';
import { UpdateScreenDto } from './dto/update-screen.dto';
import { Screen } from './entities/screen.entity';
import { ScreensGateway } from './gateways/screens.gateway';
import { parsePlayheadSample, ScreenPresenceService } from './gateways/screen-presence.service';
import { ScreenQuotaService } from './screen-quota.service';
import { PairingBurstAlertService } from './services/pairing-burst-alert.service';
import { PlayerConfigEtagCacheService } from './services/player-config-etag-cache.service';
import { buildScreenSlug } from './utils/slug.util';
import { PlaylistsService } from '../playlists/playlists.service';
import { SchedulesService } from '../schedules/schedules.service';
import { ScheduleResolverService } from '../schedules/schedule-resolver.service';
import { ScheduleTickerService } from '../schedules/schedule-ticker.service';
import { SitesService } from '../sites/sites.service';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

export interface PairingChallenge {
  code: string;
  expiresAt: string;
}

export interface CreateScreenResult {
  screen: Screen;
  /**
   * The one-shot pairing challenge for the new screen, or `null` when the
   * mint was suppressed because the org-wide pairing lock
   * (`disableSelfServicePairing`) is ON for a non-SUPER_ADMIN caller
   * (ADR 175 — a fresh screen has no per-screen override yet, so the org
   * default IS the effective lock). The screen row is still created; the
   * OWNER lifts the lock and mints a code via regeneratePairingCode.
   */
  pairing: PairingChallenge | null;
}

/**
 * Per-client ownership context (Phase 4b). Plumbed into the
 * read/mutate methods to enforce that a logged-in user only sees and
 * modifies screens they claimed (paired via a code they issued).
 *
 * Screens have a third state — the **unclaimed pool**: a row with
 * `createdByUserId IS NULL` and `tokenHash IS NULL`. Those rows are
 * deliberately visible to EVERY member of the org so any of them can
 * issue a pairing code and claim the screen — that's how the
 * release/re-pair workflow lets one client release a screen and a
 * different client re-claim it.
 *
 * The filter therefore reads as
 * `(createdByUserId = :userId OR createdByUserId IS NULL)` for
 * non-SUPER_ADMIN callers. SUPER_ADMIN sees everything (regulatory
 * access).
 */
export interface ScreenOwnershipScope {
  userId: string;
  isSuperAdmin: boolean;
}

/**
 * Minimal actor identity for audit-log attribution on screen mutations.
 * `userId` is the actorUserId on the row; `label` is the denormalised
 * actorLabel snapshot (display name or email) captured at write time so
 * the entry survives deletion of the user.
 */
export interface ScreenAuditActor {
  userId: string;
  label: string;
}

/**
 * Projection returned by {@link ScreensService.markOfflineStale} — exactly
 * the fields the offline-grace sweep's WS emit + webhook fan-out consume.
 * A narrow shape (not a full `Screen`) because the flip is a single
 * `UPDATE … RETURNING` and hydrating whole entities per sweep would undo
 * its round-trip saving.
 */
export interface OfflineFlippedScreen {
  id: string;
  organizationId: string;
  name: string;
  lastSeenAt: Date | null;
}

/**
 * Identity-only view of a screen's resolved content (Performance Plan 3.1).
 * Exactly the {scheduleId, contentKind, contentId} tuple the schedule
 * ticker diffs against its Redis "last pushed" snapshot, plus the
 * resolver's next-boundary hint — computed WITHOUT loading playlist items,
 * compositions, or baked canvases. Produced by
 * {@link ScreensService.resolveContentIdentityForScreen}; MUST stay equal to
 * the tuple the full resolver would emit (both run the same arbiter,
 * `resolveScreenContentCore`).
 */
export interface ScreenContentIdentity {
  scheduleId: string | null;
  contentKind: ScreenContentPayload['kind'] | null;
  contentId: string | null;
  nextBoundaryAt: Date | null;
}

/** Options shared by both content-resolution phases. */
export interface ResolveScreenContentOptions {
  /**
   * Preloaded org row for the suspension check + timezone lookup. The
   * schedule ticker loads each distinct org ONCE per tick and threads it
   * through here, killing the per-screen org lookups. Ignored unless its
   * `id` matches the resolve's `orgId` (tenant isolation, Rule 6). Callers
   * that omit it behave exactly as before: per-resolve lookup, fail-open on
   * read error.
   */
  org?: Organization;
  /**
   * Preloaded screen row (Performance Plan 4.2 — getNowPlaying dedup).
   * `getNowPlaying` already 404-gates through the tenant- + claim-scoped
   * `findOne`, so re-SELECTing the same row inside the resolver was a pure
   * duplicate. Ignored unless BOTH its `id` and `organizationId` match the
   * resolve's arguments (tenant isolation, Rule 6) — a mismatched row falls
   * back to the resolver's own org-scoped lookup.
   */
  screen?: Screen;
  /**
   * Internal metadata-only review input. All reads use this active PostgreSQL
   * REPEATABLE READ / SERIALIZABLE transaction and explicit server instant;
   * preloaded rows are ignored. No content hydration/signing/network work.
   * This is not authorization, a dependency fence, or a publication promise.
   */
  metadataSnapshot?: { manager: EntityManager; at: Date };
}

/**
 * Internal result of the single-arbiter core. `payload` is built only in
 * the full (hydrating) phase; the identity fields are ALWAYS populated.
 */
interface ResolvedScreenContentInternal {
  payload: ScreenContentPayload | null;
  scheduleId: string | null;
  contentKind: ScreenContentPayload['kind'] | null;
  contentId: string | null;
  nextBoundaryAt: Date | null;
}

/**
 * How old the heartbeat that carried a playhead sample may be before the
 * now-playing resolver stops trusting it: 2 × the player's
 * `HEARTBEAT_INTERVAL_MS` (30s, `apps/player/src/utils/constants.ts`) plus
 * ack slack — one missed beat is tolerated, two reads as stale. Deliberately
 * stricter than `OFFLINE_GRACE_MS` (90s) so the dashboard's position/progress
 * disappears BEFORE the status pill flips OFFLINE, never after. Freshness is
 * measured against the server-stamped `screen.lastSeenAt` (written in the
 * same targeted update as the metadata merge) — never against the sample's
 * own player-clock `lastAdvanceAtMs`.
 */
const PLAYHEAD_STALE_AFTER_MS = 65_000;

@Injectable()
export class ScreensService {
  private readonly logger = new Logger(ScreensService.name);

  /**
   * Stable namespace for the per-org `pg_advisory_xact_lock` taken around screen
   * creation (the two-arg form keys on this + `hashtext(orgId)`). Arbitrary but
   * fixed so all api replicas share the same lock space; no other code path uses
   * advisory locks today.
   */
  private static readonly SCREEN_CREATE_LOCK_NS = 0x5343524e; // 'SCRN'

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    private readonly organizations: OrganizationsService,
    // Multi-site: resolve/validate the screen's site at create + move (update).
    // SitesModule does NOT import ScreensModule, so this is a one-way dependency
    // (no forwardRef needed). Placed before the optional trailing params so the
    // positional constructor mocks in the unit tests only ever grow at the end.
    private readonly sites: SitesService,
    private readonly pairing: PairingService,
    @Inject(forwardRef(() => ScreensGateway))
    private readonly gateway: ScreensGateway,
    @Inject(forwardRef(() => PlaylistsService))
    private readonly playlistsLookup: PlaylistsService,
    @Inject(forwardRef(() => SchedulesService))
    private readonly schedulesLookup: SchedulesService,
    @Inject(forwardRef(() => ScheduleResolverService))
    private readonly scheduleResolver: ScheduleResolverService,
    @Inject(forwardRef(() => ScheduleTickerService))
    private readonly scheduleTicker: ScheduleTickerService,
    @Inject(forwardRef(() => AuditLogService))
    private readonly auditLog: AuditLogService,
    // Issue 2 — the add-first-then-scan bind path builds the identical
    // PairResponseDto the player-api `pair()` endpoint returns. forwardRef
    // breaks the ScreensModule<->PlayerApiModule cycle (PlayerApiModule
    // already imports ScreensModule).
    @Inject(forwardRef(() => PlayerConfigBuilder))
    private readonly playerConfigBuilder: PlayerConfigBuilder,
    // Screen-capture (SA-16 / ST-11). RecorderTokenService is exported by
    // PlayerApiModule (already imported via forwardRef for PlayerConfigBuilder);
    // PreviewRecordingsService owns the recording row + presigned upload;
    // StorageUsageService is the same true-footprint calculator LimitsGuard
    // uses, so the recording quota refusal matches the storage-kind gate.
    @Inject(forwardRef(() => RecorderTokenService))
    private readonly recorderTokens: RecorderTokenService,
    @Inject(forwardRef(() => PreviewRecordingsService))
    private readonly previewRecordings: PreviewRecordingsService,
    private readonly storageUsage: StorageUsageService,
    @InjectQueue(SCREEN_RECORDING_QUEUE)
    private readonly screenRecordingQueue: Queue<ScreenRecordingJobData>,
    private readonly config: ConfigService<EnvConfig, true>,
    // P2 — read-only access to the baked alert content for the resolver's
    // priority-0 branch. Only the repository is registered in ScreensModule
    // (not AlertsService), so there is no ScreensModule<->AlertsModule cycle:
    // AlertsModule imports ScreensModule one-way to set/clear the per-screen
    // alert pointer. Appended LAST (not grouped with the other @InjectRepository
    // params) so the existing positional constructor mocks in the unit tests
    // stay aligned — only one new trailing arg is needed.
    @InjectRepository(AlertBroadcast)
    private readonly alertRepo: Repository<AlertBroadcast>,
    // P2.2 — best-effort owner alert when a pairing code trips its per-code
    // attempt budget. `@Optional()` + appended LAST so the existing positional
    // constructor mocks in the unit tests stay aligned (they stop at alertRepo);
    // when unbound (tests / minimal wiring) the over-cap path simply skips the
    // alert. Never on the critical path — the alert is fire-and-forget.
    @Optional()
    private readonly pairingBurstAlert?: PairingBurstAlertService,
    // Paired-display quota enforcement at pair/bind time. `@Optional()` +
    // appended LAST so the existing positional constructor mocks in the unit
    // tests stay aligned (they stop at alertRepo / pairingBurstAlert). Always
    // bound in production (registered in ScreensModule); only pair-path specs
    // that exercise the cap pass a stub. When unbound (non-pairing specs) the
    // mint paths skip the assert — never a production state.
    @Optional()
    private readonly screenQuota?: ScreenQuotaService,
    // Phase 3.3 remainder — the Redis presence hash is now the authoritative
    // FRESH store for lastSeenAt + the player playhead; getNowPlaying reads
    // it FIRST and falls back to the `metadata.playhead` fossil (pre-deploy
    // rows / Redis flush) or on a Redis error (fail open → historical DB
    // behavior). `@Optional()` + appended LAST so the existing positional
    // constructor mocks in the unit tests stay aligned; always bound in
    // production (provided by ScreensModule). When unbound, the fallback
    // path IS the behavior — never a production state.
    @Optional()
    private readonly presence?: ScreenPresenceService,
    // Perf 3.6 — per-screen config-ETag fast-path invalidation for the
    // screen mutations that do NOT flow through the gateway emit funnels
    // (update()'s non-pushing field changes; the payload-null arms of the
    // override setters). `@Optional()` + appended LAST so the existing
    // positional constructor mocks in the unit tests stay aligned; always
    // bound in production (provided by ScreensModule).
    @Optional()
    private readonly configEtagCache?: PlayerConfigEtagCacheService,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  /**
   * Create a (standalone) screen and issue its pairing code. Video-wall
   * panels are NOT screens — they are wall-native tiles, created via
   * `VideoWallTilesService.createTile`.
   *
   * ADR 175 mint gate: when the org-wide pairing lock
   * (`disableSelfServicePairing`) is ON, NO pairing code is minted for a
   * non-SUPER_ADMIN caller — the screen is created without one and
   * `pairing` comes back `null`. A new row has no per-screen
   * `pairingLocked` override yet, so the org default IS the effective lock;
   * without this gate an EDITOR could sidestep `assertPairingAllowed`
   * during a lockdown by creating a fresh screen (create's mint has no
   * gate of its own otherwise) and attaching a rogue device via the
   * unauthenticated player `pair()`.
   */
  async create(
    orgId: string,
    dto: CreateScreenDto,
    // Phase 4b: the user who initiated the create. Persisted in the
    // pairing payload so the player-api `pair()` endpoint can claim
    // the screen for them when the device consumes the code. Left
    // optional for internal/system callers (none today) — when
    // omitted the resulting screen would be unclaimable until a
    // SUPER_ADMIN regenerates a code with a real user id.
    issuedByUserId?: string,
    // ADR 175: caller context for the mint gate above. Absent ownership
    // means an internal/non-request caller with nothing to gate — same
    // posture as `assertPairingAllowed`; the controller always passes it.
    ownership?: ScreenOwnershipScope,
    transaction?: EntityManager,
  ): Promise<CreateScreenResult> {
    if (transaction && !transaction.queryRunner?.isTransactionActive)
      throw new InternalServerErrorException(
        'Screen creation requires an active supplied transaction',
      );
    // Creating an UNPAIRED draft is now FREE — the plan screen cap counts PAIRED
    // displays and is enforced at PAIR/BIND time (ScreenQuotaService), not here.
    // The org is loaded so a missing org fails fast — findById throws
    // NotFound — before any write, AND to read the org-wide pairing lock
    // for the ADR 175 mint gate below.
    const org = transaction
      ? await transaction.getRepository(Organization).findOne({ where: { id: orgId } })
      : await this.organizations.findById(orgId);
    if (!org) throw new NotFoundException('Organization not found');

    // Multi-site: resolve the effective site BEFORE the create transaction. An
    // explicit dto.siteId must name a site in THIS org (else 400 — never bind a
    // screen to a foreign org's site); omitted falls back to the org's default
    // site (created lazily if the org somehow has none). The resolved id is set
    // on the row inside the transaction below.
    let effectiveSiteId: string;
    if (dto.siteId !== undefined) {
      const site = transaction
        ? await this.sites.findEntityForOrg(orgId, dto.siteId, transaction)
        : await this.sites.findEntityForOrg(orgId, dto.siteId);
      if (!site) {
        this.logger.warn('Screen create referenced site ' + dto.siteId + ' not in org ' + orgId);
        throw new BadRequestException('Site not found in this organization');
      }
      effectiveSiteId = site.id;
    } else {
      effectiveSiteId = transaction
        ? await this.sites.resolveDefaultSiteId(orgId, transaction)
        : await this.sites.resolveDefaultSiteId(orgId);
    }

    // The auto-derived slug retries on collision (each retry picks a fresh
    // suffix).
    const maxAttempts = 5;

    // Slug allocation runs inside ONE transaction that first takes a per-org
    // advisory lock, so concurrent creates serialize their auto-derived slug
    // collision-retry on the same org without two requests racing the same
    // suffix. The lock is transaction-scoped — Postgres auto-releases it on
    // commit/rollback — and keyed on the org id, so other orgs never block. NOTE:
    // there is NO cap check here any more — creating an unpaired draft is free;
    // the plan cap is enforced at pair/bind time by ScreenQuotaService.
    // Tenant guard: a caller-supplied currentGroupId must belong to this org
    // (the FK has no org component) — 404 a foreign / missing group BEFORE we
    // take the per-org advisory lock and allocate a slug.
    await this.assertGroupInOrg(orgId, dto.currentGroupId ?? null, transaction);

    const persist = async (manager: EntityManager): Promise<Screen | null> => {
      await this.lockScreenOrganization(orgId, manager);
      const repo = manager.getRepository(Screen);

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const slug = buildScreenSlug(dto.name);
        const entity = repo.create({
          organizationId: orgId,
          siteId: effectiveSiteId,
          name: dto.name,
          slug,
          orientation: dto.orientation ?? ScreenOrientation.LANDSCAPE,
          resolutionW: dto.resolutionW ?? 1920,
          resolutionH: dto.resolutionH ?? 1080,
          status: ScreenStatus.PAIRING,
          tokenHash: null,
          lastSeenAt: null,
          lastIp: null,
          userAgent: null,
          currentGroupId: dto.currentGroupId ?? null,
          metadata: dto.metadata ?? {},
        });
        try {
          // Nested transaction → SAVEPOINT: a slug unique-violation rolls back
          // ONLY this attempt, leaving the advisory lock + outer txn intact so
          // the retry can run (a bare insert error would abort the whole txn).
          return await manager.transaction((inner) => inner.getRepository(Screen).save(entity));
        } catch (error: unknown) {
          if (error instanceof QueryFailedError && /slug/i.test(error.message)) {
            this.logger.warn(
              'Screen slug collision on attempt ' + (attempt + 1) + '; retrying with fresh suffix',
            );
            continue;
          }
          throw this.wrapPersistError(error, 'create');
        }
      }
      return null;
    };
    const saved = transaction
      ? await persist(transaction)
      : await this.screenRepo.manager.transaction(persist);
    if (!saved) {
      this.logger.error(
        'Failed to allocate a unique screen slug after 5 attempts',
        new Error('Sanitized slug allocation failure').stack,
      );
      throw new InternalServerErrorException('Failed to allocate a unique screen slug');
    }

    if (transaction) {
      this.logger.log('Prepared screen ' + saved.id + ' inside caller transaction in org ' + orgId);
      return { screen: saved, pairing: null };
    }

    // ADR 175 mint gate (see the method docblock): under an effective org
    // lock a gated caller gets the screen but NO pairing code — mirroring
    // assertPairingAllowed's arms exactly (SUPER_ADMIN bypasses; absent
    // ownership = internal caller, nothing to gate).
    const mintSuppressed =
      ownership !== undefined && !ownership.isSuperAdmin && org.disableSelfServicePairing === true;

    let pairing: { code: string; expiresAt: Date } | null = null;
    if (mintSuppressed) {
      this.logger.warn(
        'event=pairing_mint_suppressed_locked org_id=' +
          orgId +
          ' screen_id=' +
          saved.id +
          ' actor_user_id=' +
          (issuedByUserId ?? 'unknown') +
          ' lock_source=org',
      );
    } else {
      try {
        pairing = await this.pairing.issue(saved.id, orgId, issuedByUserId);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Screen ' + saved.id + ' created but pairing issue failed: ' + err.message,
          err.stack,
        );
        // Roll back the screen row so the user can retry without leaking a "stuck" screen.
        await this.screenRepo.delete({ id: saved.id, organizationId: orgId });
        throw new InternalServerErrorException('Failed to issue pairing code');
      }
    }

    this.logger.log(
      'Created screen ' +
        saved.id +
        ' (name="' +
        saved.name +
        '") in org ' +
        orgId +
        (pairing ? ', pairing code issued' : ', pairing code suppressed (org pairing lock)'),
    );

    return {
      screen: saved,
      pairing: pairing
        ? {
            code: pairing.code,
            expiresAt: pairing.expiresAt.toISOString(),
          }
        : null,
    };
  }

  async findAll(
    orgId: string,
    query: ListScreensQueryDto,
    ownership?: ScreenOwnershipScope,
  ): Promise<PaginatedResult<Screen>> {
    // LEFT JOIN playlists so consumers can render the assigned playlist's
    // name without an N+1 follow-up call. The join is intentionally LEFT
    // (not inner) so a screen with currentPlaylistId = NULL or pointing at
    // a deleted/foreign-org playlist still comes back — playlistName just
    // collapses to null in those cases.
    const qb = this.screenRepo
      .createQueryBuilder('s')
      .leftJoin(
        Playlist,
        'pl',
        'pl.id = s.current_playlist_id AND pl.organization_id = s.organization_id',
      )
      .addSelect('pl.name', 's_currentPlaylistName')
      .where('s.organizationId = :orgId', { orgId })
      .orderBy('s.createdAt', 'DESC')
      .skip(query.skip)
      .take(query.take);

    // Per-client ownership (Phase 4b): a logged-in user sees screens
    // they claimed PLUS every screen currently in the unclaimed pool
    // (createdByUserId IS NULL). The OR-IS-NULL clause is what
    // makes the release/re-pair workflow work — a released screen
    // becomes visible to every member of the org so any of them can
    // issue a fresh pairing code. SUPER_ADMIN bypasses.
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('(s.createdByUserId = :ownerId OR s.createdByUserId IS NULL)', {
        ownerId: ownership.userId,
      });
    }

    if (query.status !== undefined) {
      qb.andWhere('s.status = :status', { status: query.status });
    }
    if (query.groupId !== undefined) {
      qb.andWhere('s.currentGroupId = :groupId', { groupId: query.groupId });
    } else if (query.ungrouped) {
      qb.andWhere('s.currentGroupId IS NULL');
    }
    if (query.playlistId !== undefined) {
      qb.andWhere('s.currentPlaylistId = :playlistId', { playlistId: query.playlistId });
    }
    if (query.search !== undefined && query.search.length > 0) {
      qb.andWhere("LOWER(s.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }
    const { entities, raw } = await qb.getRawAndEntities<{
      s_currentPlaylistName: string | null;
    }>();
    // Pair each entity with its raw row by index — TypeORM preserves order.
    for (let i = 0; i < entities.length; i += 1) {
      entities[i].currentPlaylistName = raw[i]?.s_currentPlaylistName ?? null;
    }

    // getRawAndEntities does not give us a total; run the count separately.
    // We deliberately drop the leftJoin from the count query — joining a
    // many-to-one for COUNT(*) just adds work.
    const countQb = this.screenRepo
      .createQueryBuilder('s')
      .where('s.organizationId = :orgId', { orgId });
    if (ownership && !ownership.isSuperAdmin) {
      countQb.andWhere('(s.createdByUserId = :ownerId OR s.createdByUserId IS NULL)', {
        ownerId: ownership.userId,
      });
    }
    if (query.status !== undefined) {
      countQb.andWhere('s.status = :status', { status: query.status });
    }
    if (query.groupId !== undefined) {
      countQb.andWhere('s.currentGroupId = :groupId', { groupId: query.groupId });
    } else if (query.ungrouped) {
      countQb.andWhere('s.currentGroupId IS NULL');
    }
    if (query.playlistId !== undefined) {
      countQb.andWhere('s.currentPlaylistId = :playlistId', { playlistId: query.playlistId });
    }
    if (query.search !== undefined && query.search.length > 0) {
      countQb.andWhere("LOWER(s.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }
    const total = await countQb.getCount();

    return {
      data: entities,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  /**
   * Fleet-wide screen status tally for the active org — the data behind the
   * dashboard's "X online / Y offline" counters and the "needs attention"
   * badge. Tenant-scoped (`organizationId`) and per-client-ownership-scoped
   * (the same claim-or-unclaimed-pool filter {@link findAll} uses for
   * non-superadmin callers).
   *
   * Computed with a single grouped `COUNT(*)` over `status` — never paging
   * rows into memory — so the numbers stay correct across the WHOLE fleet even
   * though the list endpoint is paginated. `attention` (enabled screens in
   * `error`) is a separate small count and is therefore always <= `error`.
   */
  async getStats(orgId: string, ownership?: ScreenOwnershipScope): Promise<ScreenStatsResult> {
    try {
      // Grouped per-status count: SELECT s.status, COUNT(*) GROUP BY s.status.
      const statusQb = this.screenRepo
        .createQueryBuilder('s')
        .select('s.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .where('s.organizationId = :orgId', { orgId })
        .groupBy('s.status');
      this.applyStatsOwnership(statusQb, ownership);

      const rows = await statusQb.getRawMany<{ status: ScreenStatus; count: string }>();

      const buckets: Record<ScreenStatus, number> = {
        [ScreenStatus.ONLINE]: 0,
        [ScreenStatus.OFFLINE]: 0,
        [ScreenStatus.ERROR]: 0,
        [ScreenStatus.PAIRING]: 0,
      };
      for (const row of rows) {
        // Defensive: only fold known status buckets; ignore any unexpected value.
        if (row.status in buckets) {
          buckets[row.status] = Number(row.count) || 0;
        }
      }

      const online = buckets[ScreenStatus.ONLINE];
      const offline = buckets[ScreenStatus.OFFLINE];
      const error = buckets[ScreenStatus.ERROR];
      const pairing = buckets[ScreenStatus.PAIRING];
      const total = online + offline + error + pairing;

      // "Needs attention" = enabled screens currently in error. Computed with a
      // separate small count (clearer than conditional aggregation); the
      // identical WHERE guarantees it is a subset of `error`.
      const attentionQb = this.screenRepo
        .createQueryBuilder('s')
        .where('s.organizationId = :orgId', { orgId })
        .andWhere('s.enabled = :enabled', { enabled: true })
        .andWhere('s.status = :errorStatus', { errorStatus: ScreenStatus.ERROR });
      this.applyStatsOwnership(attentionQb, ownership);
      const attention = await attentionQb.getCount();

      // PAIRED displays = the plan-quota basis (paired non-sample screens +
      // paired video-wall tiles), via the single canonical counter. Reported
      // ORG-WIDE (the quota itself is org-wide, not per-ownership-slice) so the
      // dashboard can show "N of M displays paired" against the plan cap
      // alongside the per-status fleet breakdown above.
      const paired = (await this.screenQuota?.countPairedDisplays(orgId)) ?? 0;

      return { total, online, offline, pairing, error, attention, paired };
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to load screen stats for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to load screen stats');
    }
  }

  /**
   * Apply the per-client ownership filter (claim-or-unclaimed-pool, bypassed
   * for SUPER_ADMIN) to a stats query builder — the exact same predicate
   * {@link findAll} uses, so the tally and the list always agree. Mutates and
   * returns the passed builder.
   */
  private applyStatsOwnership(
    qb: SelectQueryBuilder<Screen>,
    ownership?: ScreenOwnershipScope,
  ): SelectQueryBuilder<Screen> {
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('(s.createdByUserId = :ownerId OR s.createdByUserId IS NULL)', {
        ownerId: ownership.userId,
      });
    }
    return qb;
  }

  /** Reuse the established create/pair advisory namespace before taking a screen lock. */
  private async lockScreenOrganization(orgId: string, manager: EntityManager): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [
      ScreensService.SCREEN_CREATE_LOCK_NS,
      orgId,
    ]);
  }

  private async lockScreenPairingAuthority(
    orgId: string,
    userId: string,
    manager: EntityManager,
    permittedRoles: readonly OrgRole[] = [OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR],
  ): Promise<{ organization: Organization; ownership: ScreenOwnershipScope }> {
    if (!manager.queryRunner?.isTransactionActive)
      throw new InternalServerErrorException('Pairing authority requires an active transaction');
    // Account teardown takes org -> membership -> user. Hold those same
    // authority rows in that order until commit, before org advisory/screen
    // locks, so a ban/removal/suspension cannot commit during a target wait.
    const organization = await manager.getRepository(Organization).findOne({
      where: { id: orgId },
      lock: { mode: 'pessimistic_read' },
    });
    if (!organization || organization.suspendedAt)
      throw new ForbiddenException('Workspace is unavailable for pairing');
    const membership = await manager.getRepository(Membership).findOne({
      where: { organizationId: orgId, userId: userId, isActive: true },
      lock: { mode: 'pessimistic_read' },
    });
    if (!membership || !permittedRoles.includes(membership.role)) {
      throw new ForbiddenException('Pairing code is no longer authorized. Generate a new code.');
    }
    const issuer = await manager.getRepository(User).findOne({
      where: { id: userId },
      select: { id: true, systemRole: true, deletedAt: true, disabledAt: true },
      lock: { mode: 'pessimistic_read' },
    });
    if (!issuer || issuer.deletedAt || issuer.disabledAt)
      throw new ForbiddenException('Pairing code is no longer authorized. Generate a new code.');
    return {
      organization,
      ownership: { userId, isSuperAdmin: issuer.systemRole === SystemRole.SUPER_ADMIN },
    };
  }

  private async withLockedScreen<T>(
    orgId: string,
    id: string,
    ownership: ScreenOwnershipScope | undefined,
    work: (screen: Screen, manager: EntityManager) => Promise<T>,
    serializePairing = false,
  ): Promise<T> {
    return this.screenRepo.manager.transaction(async (manager) => {
      if (serializePairing) await this.lockScreenOrganization(orgId, manager);
      return work(await this.findOne(orgId, id, ownership, manager), manager);
    });
  }

  async findOne(
    orgId: string,
    id: string,
    ownership?: ScreenOwnershipScope,
    manager?: EntityManager,
  ): Promise<Screen> {
    // LEFT JOIN playlists so the single-screen detail endpoint exposes the
    // currently-assigned playlist's name without an N+1 lookup. Same null
    // semantics as findAll: missing FK or orphaned reference => null.
    const qb = (manager?.getRepository(Screen) ?? this.screenRepo)
      .createQueryBuilder('s')
      .leftJoin(
        Playlist,
        'pl',
        'pl.id = s.current_playlist_id AND pl.organization_id = s.organization_id',
      )
      .addSelect('pl.name', 's_currentPlaylistName')
      .where('s.id = :id', { id })
      .andWhere('s.organizationId = :orgId', { orgId });

    // Same claim-or-unclaimed-pool filter as findAll (Phase 4b).
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('(s.createdByUserId = :ownerId OR s.createdByUserId IS NULL)', {
        ownerId: ownership.userId,
      });
    }

    if (manager) {
      if (!manager.queryRunner?.isTransactionActive)
        throw new InternalServerErrorException(
          'Screen publication requires an active supplied transaction',
        );
      // Lock only the screen side of the nullable playlist join.
      qb.setLock('pessimistic_write', undefined, ['s']);
    }

    const { entities, raw } = await qb.getRawAndEntities<{
      s_currentPlaylistName: string | null;
    }>();
    const screen = entities[0];
    if (!screen) {
      // 404 (not 403) for foreign rows so we don't leak existence
      // of other users' screen ids.
      // Canonical 404 — no identifier in the message. Matches the
      // wording thrown by ScreenIdPipe so a slug-input miss and a
      // UUID-input miss are indistinguishable on the wire, closing
      // the cross-tenant existence leak.
      throw new NotFoundException('Screen not found in this organization');
    }
    screen.currentPlaylistName = raw[0]?.s_currentPlaylistName ?? null;
    return screen;
  }

  async update(
    orgId: string,
    id: string,
    dto: UpdateScreenDto,
    ownership?: ScreenOwnershipScope,
  ): Promise<Screen> {
    // Hash outside the row lock. Authorize first so a foreign/missing target
    // cannot force bcrypt work; the write still rechecks scope inside its lock.
    let preparedPinHash: string | null | undefined;
    if (dto.disconnectPin !== undefined) {
      await this.findOne(orgId, id, ownership);
      preparedPinHash =
        dto.disconnectPin === null || dto.disconnectPin === ''
          ? null
          : await bcrypt.hash(dto.disconnectPin, 12);
    }
    let committed: {
      saved: Screen;
      prevEnabled: boolean;
      prevForceFullscreen: boolean;
      prevDisconnectPinHash: string | null;
    } | null = null;
    // A PostgreSQL unique violation aborts its transaction. Each regenerated
    // slug attempt therefore gets a fresh transaction and a fresh scoped row.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      let regenerateSlug = false;
      try {
        committed = await this.screenRepo.manager.transaction(async (manager) => {
          const repository = manager.getRepository(Screen);
          const screen = await this.findOne(orgId, id, ownership, manager);
          const previous = {
            prevEnabled: screen.enabled,
            prevForceFullscreen: screen.forceFullscreen,
            prevDisconnectPinHash: screen.disconnectPinHash,
          };
          regenerateSlug =
            dto.name !== undefined && dto.name !== screen.name && dto.slug === undefined;
          if (dto.name !== undefined) {
            screen.name = dto.name;
          }
          if (dto.slug !== undefined && dto.slug !== screen.slug) {
            const conflict = await repository.findOne({
              where: { slug: dto.slug },
              select: { id: true },
            });
            if (conflict && conflict.id !== screen.id) {
              throw new ConflictException(
                'slug "' + dto.slug + '" is already in use by another screen',
              );
            }
            screen.slug = dto.slug;
          }
          if (dto.orientation !== undefined) {
            screen.orientation = dto.orientation;
          }
          if (dto.resolutionW !== undefined) {
            screen.resolutionW = dto.resolutionW;
          }
          if (dto.resolutionH !== undefined) {
            screen.resolutionH = dto.resolutionH;
          }
          if (dto.currentGroupId !== undefined) {
            // Tenant guard: the FK has no org component, so a foreign group id would
            // otherwise stick — 404 a cross-org / missing group before persisting.
            await this.assertGroupInOrg(orgId, dto.currentGroupId, manager);
            screen.currentGroupId = dto.currentGroupId;
          }
          // Multi-site: a PATCH may MOVE the screen to another site. The target must
          // name a site in THIS org (else 400) so a screen can never be re-homed into
          // a foreign org's site — the second half of two-level tenant isolation.
          if (dto.siteId !== undefined && dto.siteId !== screen.siteId) {
            const site = await this.sites.findEntityForOrg(orgId, dto.siteId);
            if (!site) {
              this.logger.warn(
                'Screen ' + id + ' update referenced site ' + dto.siteId + ' not in org ' + orgId,
              );
              throw new BadRequestException('Site not found in this organization');
            }
            screen.siteId = site.id;
          }
          if (dto.metadata !== undefined) {
            screen.metadata = dto.metadata;
          }
          if (dto.enabled !== undefined) {
            screen.enabled = dto.enabled;
          }
          if (dto.forceFullscreen !== undefined) {
            screen.forceFullscreen = dto.forceFullscreen;
          }
          // Per-screen pairing lock override (ADR 175). Tri-state: true locks THIS
          // screen, false explicitly opens it, null reverts to inherit the org-wide
          // default. OWNER-only — the controller field-gates before we get here.
          if (dto.pairingLocked !== undefined) {
            screen.pairingLocked = dto.pairingLocked;
          }
          // Per-screen disconnect-PIN override (ADR 175). null / "" clears the
          // override (revert to the org PIN); a 4..8 digit string (validated by the
          // DTO) sets it. Same scheme as the org PIN in OrganizationsService.updateMe:
          // ONLY a bcrypt hash is stored (cost 12, salted + slow, so the low-entropy
          // PIN can't be brute-forced offline from a leaked hash); the plaintext is
          // never persisted, logged, or returned. bcrypt re-salts every call, so a
          // set always re-hashes rather than diffing. OWNER-only (controller gate).
          if (dto.disconnectPin !== undefined) {
            screen.disconnectPinHash = preparedPinHash ?? null;
          }
          if (dto.deviceKind !== undefined) {
            screen.deviceKind = dto.deviceKind;
          }
          if (dto.capabilities !== undefined) {
            // Sanitize to the known capability keys + boolean values so an arbitrary
            // client object can never land in the jsonb column.
            const caps: ScreenCapabilities = {};
            for (const key of KIOSK_CAPABILITY_KEYS) {
              if (typeof dto.capabilities[key] === 'boolean') {
                caps[key] = dto.capabilities[key];
              }
            }
            screen.capabilities = caps;
          }
          if (regenerateSlug && dto.name !== undefined) screen.slug = buildScreenSlug(dto.name);
          return { saved: await repository.save(screen), ...previous };
        });
        break;
      } catch (error: unknown) {
        if (error instanceof QueryFailedError && /slug/i.test(error.message)) {
          if (regenerateSlug) {
            this.logger.warn(
              'Screen slug collision on update attempt ' +
                (attempt + 1) +
                '; retrying in a fresh transaction',
            );
            continue;
          }
          throw new ConflictException('Screen slug is already in use by another screen');
        }
        throw this.wrapPersistError(error, 'update');
      }
    }
    if (!committed) {
      this.logger.error(
        'Failed to allocate a unique screen slug after 5 attempts',
        new Error('Sanitized slug allocation failure').stack,
      );
      throw new InternalServerErrorException('Failed to allocate a unique screen slug');
    }
    const { saved, prevEnabled, prevForceFullscreen, prevDisconnectPinHash } = committed;
    if (dto.disconnectPin !== undefined && saved.disconnectPinHash !== prevDisconnectPinHash) {
      this.logger.log(
        'Screen ' +
          saved.id +
          (saved.disconnectPinHash === null
            ? ' disconnect PIN override cleared (org PIN now applies)'
            : ' disconnect PIN override set'),
      );
    }

    this.logger.log('Updated screen ' + saved.id + ' in org ' + orgId);

    // Perf 3.6 — any updated screen field can ride the player config
    // (name/orientation/resolution/slug/…), but only the enabled /
    // forceFullscreen flips below push an event (whose gateway funnel
    // invalidates). Drop the fast-path ETag entry unconditionally so a
    // conditional poll after a non-pushing field change can never 304
    // against the pre-update content. Fire-and-forget; never throws.
    void this.configEtagCache?.invalidateScreen(saved.id);

    // Disabling/enabling must reach a connected player immediately, not wait
    // for the next poll: push the freshly-resolved content (a disabled screen
    // resolves to the `sleep` blank arm; re-enabling resolves to its restored
    // content). Best-effort — a socket hiccup must never fail the update.
    if (dto.enabled !== undefined && dto.enabled !== prevEnabled) {
      try {
        const resolved = await this.resolveActiveContentForScreen(orgId, saved.id);
        if (resolved.payload) {
          this.gateway.emitContentUpdated(saved.id, resolved.payload);
        } else {
          this.gateway.emitConfigUpdated(saved.id);
        }
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to push content after enabled toggle for screen ' + saved.id + ': ' + err.message,
        );
      }
    }

    // Flipping "Force fullscreen (auto)" must reach a connected player
    // immediately, not wait for the next config poll. Content is unchanged,
    // so a config-only nudge suffices: the player refetches /v1/player/config
    // on `config:updated`. Best-effort — a socket hiccup must never fail the
    // update.
    if (dto.forceFullscreen !== undefined && dto.forceFullscreen !== prevForceFullscreen) {
      try {
        this.gateway.emitConfigUpdated(saved.id);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to emit config:updated after forceFullscreen toggle for screen ' +
            saved.id +
            ': ' +
            err.message,
        );
      }
    }

    // A disconnect-PIN override change must reach a connected player promptly
    // (its `disconnectPinRequired` flag may have flipped) — same config-only
    // nudge as forceFullscreen above. A set always re-hashes (bcrypt re-salts),
    // so any PATCH that carried `disconnectPin` and changed the stored hash
    // emits. Best-effort — a socket hiccup must never fail the update.
    if (dto.disconnectPin !== undefined && saved.disconnectPinHash !== prevDisconnectPinHash) {
      try {
        this.gateway.emitConfigUpdated(saved.id);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to emit config:updated after disconnect-PIN override change for screen ' +
            saved.id +
            ': ' +
            err.message,
        );
      }
    }

    return saved;
  }

  async remove(orgId: string, id: string, ownership?: ScreenOwnershipScope): Promise<void> {
    const screen = await this.findOne(orgId, id, ownership);
    try {
      await this.screenRepo.remove(screen);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'remove');
    }
    this.logger.log('Deleted screen ' + id + ' from org ' + orgId);
  }

  /**
   * Resolve a denormalised `actorLabel` for an audit row, best-effort. Reuses
   * the gateway's non-throwing name resolver (the same one the editor-presence
   * hint uses); falls back to the bare userId if the gateway is unavailable or
   * the lookup fails. NEVER throws — audit attribution must not endanger the
   * pairing flow.
   */
  private async resolveAuditActorLabel(userId: string): Promise<string> {
    try {
      const actor = await this.gateway.resolveActorName(userId);
      return actor.name;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'resolveAuditActorLabel: name lookup failed for ' +
          userId +
          ', using id fallback: ' +
          err.message,
      );
      return userId;
    }
  }

  /**
   * Fire-and-forget audit write for a pairing/screen-claim action (P2.2).
   *
   * CRITICAL: this is the reliability seam flagged in the redesign (§7 #6). An
   * audit-service hiccup must NEVER fail or roll back a bind/confirm/release.
   * The whole body is wrapped: actor-label resolution and `auditLog.record`
   * (which is itself best-effort and swallows persistence errors, but may be a
   * minimal/throwing stub in tests or unbound in minimal wiring) are both
   * caught and degraded to a `logger.warn`. Awaited so the row is written before
   * the method returns in the happy path, but the await can only ever resolve —
   * it can never reject into the caller.
   */
  private async recordPairingAudit(params: {
    orgId: string;
    actorUserId: string;
    action: AuditAction;
    screenId: string;
    screenName: string;
    metadata?: AuditLogMetadata;
  }): Promise<void> {
    try {
      const actorLabel = await this.resolveAuditActorLabel(params.actorUserId);
      await this.auditLog.record({
        organizationId: params.orgId,
        actorUserId: params.actorUserId,
        actorLabel,
        action: params.action,
        targetType: 'screen',
        targetId: params.screenId,
        targetLabel: params.screenName,
        metadata: params.metadata ?? null,
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Pairing audit write skipped (action=' +
          params.action +
          ' screen=' +
          params.screenId +
          '): ' +
          err.message,
      );
    }
  }

  /**
   * Shared over-cap enforcement for both failed-bind branches of
   * {@link bindDevice} (already-paired screen, and invalid/expired code). Records
   * the failed attempt against the per-code budget (P1.5) and, when the budget
   * is now exhausted, BURNS the live code, writes a best-effort
   * `SCREEN_BINDING_REJECTED` audit row, fires the best-effort burst-fail owner
   * alert (P2.2), and throws 429. Below the cap it is a no-op (the caller throws
   * its own 400/409). The audit + alert run only on the trip — so one burst
   * produces one audit row + one (debounced) alert, not one-per-attempt.
   */
  private async enforceBindAttemptBudget(
    orgId: string,
    screen: Screen,
    actorUserId: string,
    code: string,
    reason: string,
  ): Promise<void> {
    const { attempts, overCap } = await this.pairing.recordFailedAttempt(code);
    if (!overCap) {
      return;
    }
    await this.pairing.invalidateCode(code);

    // Best-effort audit + owner alert on the trip only. Neither may throw into
    // the bind path — both are internally guarded; the burst alert is also
    // skipped silently when the optional service is unbound (tests).
    await this.recordPairingAudit({
      orgId,
      actorUserId,
      action: AuditAction.SCREEN_BINDING_REJECTED,
      screenId: screen.id,
      screenName: screen.name,
      metadata: { rejectionReason: reason },
    });
    if (this.pairingBurstAlert) {
      // Fire-and-forget: the alert never throws, but it may chain owner-lookup +
      // mailer retries once real SMTP is wired — don't make a failed-pairing 429
      // wait on it. Debounce already caps it to one send per window.
      void this.pairingBurstAlert
        .notifyBurst(orgId, {
          screenId: screen.id,
          screenName: screen.name,
          attempts,
        })
        .catch(() => undefined);
    }

    throw new HttpException(
      'Too many pairing attempts for this code. A new code is required.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Pairing lock gate (pairing-redesign P2.3, per-screen override + owner-arm
   * removal per ADR 175).
   *
   * Effective lock = `screen.pairingLocked ?? org.disableSelfServicePairing`
   * — a tri-state screen override: `true` locks THIS screen even when the org
   * default is open, `false` explicitly opens it even when the org-wide
   * switch is ON, and NULL (every pre-existing row) inherits the org default.
   * When the effective lock is ON, self-service pairing (generate code / bind
   * / confirm) is refused with 403 for EVERY dashboard role — ADR 175 removed
   * the former "restrict pairing to owners" arm, so the OWNER lifts the lock
   * (PATCH /v1/screens/:id or /v1/organizations/me) instead of bypassing it.
   * A platform SUPER_ADMIN still bypasses (regulatory access, mirrors the
   * ownership filter).
   *
   * The org read only happens when the screen override is NULL AND the caller
   * is a gated HTTP caller, so the common default path adds at most the one
   * query it always had — and none at all when the screen decides. An absent
   * `ownership` means an internal/non-request caller with no role context,
   * for which there is nothing to gate, so it is a no-op (real pairing
   * requests always carry ownership from the controller).
   */
  private async assertPairingAllowed(
    orgId: string,
    ownership: ScreenOwnershipScope | undefined,
    screen: Pick<Screen, 'id' | 'pairingLocked'>,
    organization?: Pick<Organization, 'disableSelfServicePairing'>,
  ): Promise<void> {
    // No caller context (internal call / unit test) ⇒ nothing to gate. Real
    // pairing requests always carry ownership from the controller.
    if (!ownership) {
      return;
    }
    if (ownership.isSuperAdmin) {
      return;
    }
    // `undefined` (partial test fixture / legacy row not yet migrated in a
    // rolling deploy) is treated exactly like NULL: inherit the org default.
    const screenOverride = screen.pairingLocked ?? null;
    const locked =
      screenOverride !== null
        ? screenOverride
        : (organization ?? (await this.organizations.findById(orgId))).disableSelfServicePairing;
    if (!locked) {
      return;
    }
    this.logger.warn(
      'event=pairing_blocked_locked org_id=' +
        orgId +
        ' screen_id=' +
        screen.id +
        ' actor_user_id=' +
        ownership.userId +
        ' lock_source=' +
        (screenOverride !== null ? 'screen' : 'org'),
    );
    throw new ForbiddenException(
      'Pairing is locked for this screen. The organization owner can unlock it in the screen or organization settings.',
    );
  }

  async regeneratePairingCode(
    orgId: string,
    id: string,
    issuedByUserId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<PairingChallenge> {
    // Tenant-/claim-scope the row FIRST (foreign rows 404 exactly as before),
    // then gate — the per-screen `pairingLocked` override (ADR 175) needs the
    // loaded row. The gate still runs before every side effect (save / issue).
    let screen: Screen;
    try {
      screen = await this.withLockedScreen(orgId, id, ownership, async (screen, manager) => {
        await this.assertPairingAllowed(orgId, ownership, screen);
        // Hard lock: a paired screen owns its slot until an admin explicitly
        // unlocks it. Without this guard, any EDITOR could silently kick the
        // device by minting a fresh code on top of the existing lock.
        if (screen.tokenHash !== null) {
          this.logger.warn(
            'Refused to regenerate pairing code for paired screen ' +
              screen.id +
              ' in org ' +
              orgId +
              ' — unlock required',
          );
          throw new ConflictException(
            'Screen is currently paired to a device. Unlock it before generating a new pairing code.',
          );
        }
        screen.status = ScreenStatus.PAIRING;
        return manager.getRepository(Screen).save(screen);
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'regeneratePairingCode');
    }

    const issued = await this.pairing.issue(screen.id, orgId, issuedByUserId);
    this.logger.log(
      'Regenerated pairing code for screen ' +
        screen.id +
        ' in org ' +
        orgId +
        ' (issuer ' +
        issuedByUserId +
        ')',
    );
    return {
      code: issued.code,
      expiresAt: issued.expiresAt.toISOString(),
    };
  }

  /** Mint from current code-issuer/target authority inside the org quota transaction. */
  async completeScreenCodePairing(
    orgId: string,
    screenId: string,
    issuedByUserId: string,
    tokenHash: string,
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<{ screen: Screen; organization: Organization; adoptedFromSample: boolean }> {
    if (!orgId || !screenId || !issuedByUserId || !/^[0-9a-f]{64}$/.test(tokenHash)) {
      throw new BadRequestException('Invalid pairing authorization');
    }
    try {
      const committed = await this.screenRepo.manager.transaction(async (manager) => {
        const { organization, ownership } = await this.lockScreenPairingAuthority(
          orgId,
          issuedByUserId,
          manager,
        );
        await this.lockScreenOrganization(orgId, manager);
        if (!this.screenQuota)
          throw new InternalServerErrorException('Pairing quota admission is unavailable');
        await this.screenQuota.assertCanPairWithinQuota(orgId, manager);
        const screen = await this.findOne(orgId, screenId, ownership, manager);
        await this.assertPairingAllowed(orgId, ownership, screen, organization);
        if (screen.tokenHash !== null) {
          throw new ForbiddenException(
            'Screen is already paired to another device. Unlock it from the dashboard before re-pairing.',
          );
        }
        const adoptedFromSample = screen.isSample;
        screen.isSample = false;
        screen.tokenHash = tokenHash;
        screen.tokenIssuedAt = new Date();
        screen.createdByUserId = issuedByUserId;
        screen.lastIp = meta.ip;
        screen.userAgent = meta.userAgent;
        return {
          screen: await manager.getRepository(Screen).save(screen),
          organization,
          adoptedFromSample,
        };
      });
      this.logger.log(
        'Paired screen ' + screenId + ' in org ' + orgId + ' with current code issuer authority',
      );
      return committed;
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'completeScreenCodePairing');
    }
  }

  /**
   * Issue 2 — ADD-FIRST, THEN SCAN. Bind an already-created screen to an
   * unpaired device that is displaying a short device pairing code.
   *
   * The operator scans (or types) the code shown on the player; the dashboard
   * calls this with that code. We:
   *  1. tenant- + claim-scope the screen via `findOne` (404s a foreign row);
   *  2. refuse if the screen is already paired (token present) — the operator
   *     must unlock first, mirroring the legacy `pair()` defense-in-depth;
   *  3. consume the DEVICE code (single-use getdel) → the opaque deviceId;
   *  4. mint a fresh screen token, stamping `createdByUserId` IN THE SAME save
   *     (the DB CHECK `CK_screens_no_token_without_owner` forbids a token
   *     without an owner) and recording the bind ip/ua;
   *  5. build the identical PairResponseDto the player-api `pair()` returns and
   *     stash it under the deviceId so the polling device collects its token +
   *     config (single-use).
   *
   * The device endpoints are org-agnostic by design; the org is bound only
   * here, at the authenticated dashboard call. The legacy code-typed-by-device
   * flow (`POST /v1/player/pair`) is untouched.
   *
   * Mutual confirmation (pairing-redesign P2.1): when
   * `PAIRING_REQUIRE_CONFIRMATION` is ON, this method becomes PHASE 1 only — it
   * consumes the code (resolving the deviceId) and stashes a human verification
   * phrase, but mints NO token and writes NO `tokenHash` / `createdByUserId`
   * (so the DB CHECK `CK_screens_no_token_without_owner` is never approached).
   * It returns the phrase for the dashboard + device to display; the token is
   * minted only at {@link confirmBinding} once the operator confirms the
   * phrase shown on the physical screen matches. When the flag is OFF (default)
   * the original immediate-bind behaviour is byte-for-byte unchanged
   * (`bound:true`, token minted + claim stashed in this call).
   */
  async bindDevice(
    orgId: string,
    userId: string,
    screenId: string,
    code: string,
    meta: { ip: string | null; userAgent: string | null },
    ownership?: ScreenOwnershipScope,
  ): Promise<
    | { screenId: string; bound: true }
    | { screenId: string; bound: false; verification: PairingVerification }
  > {
    // Row first, gate second (see regeneratePairingCode) — the per-screen
    // `pairingLocked` override needs the loaded row; the gate still runs
    // BEFORE the code is consumed or anything is saved.
    const screen = await this.findOne(orgId, screenId, ownership);
    await this.assertPairingAllowed(orgId, ownership, screen);

    if (screen.tokenHash !== null) {
      this.logger.warn(
        'Refused pair-device on already-paired screen ' +
          screen.id +
          ' in org ' +
          orgId +
          ' — unlock required',
      );
      // Count this failed bind toward the per-code budget (the code is still
      // live — the lock check runs before consume). On over-cap, burn the code
      // and 429 so a repeated bind against a locked screen can't keep a public
      // code alive for guessing.
      await this.enforceBindAttemptBudget(orgId, screen, userId, code, 'already_paired');
      throw new ConflictException(
        'Screen is already paired. Unlock it before pairing a new device.',
      );
    }

    const consumed = await this.pairing.consumeDeviceCode(code);
    if (!consumed) {
      // P1.5 global per-code budget: a publicly-visible device code can be
      // brute-poll-claimed across many IPs (defeating the per-IP throttle), so
      // cap the total failed bind attempts against a single code. The budget is
      // keyed by the submitted code's hash (IP-independent) and self-cleans via
      // the code TTL. On over-cap, invalidate the live code and reject 429 so
      // the player must re-request a fresh code.
      await this.enforceBindAttemptBudget(orgId, screen, userId, code, 'attempt_budget_exceeded');
      throw new BadRequestException('Invalid or expired pairing code');
    }

    // P2.1 PHASE 1: defer the token. Generate + stash a verification phrase and
    // return it WITHOUT touching tokenHash / createdByUserId. The screen row
    // stays unpaired (CK_screens_no_token_without_owner untouched) until the
    // operator confirms the on-screen phrase at confirmBinding(), which mints
    // the token in one save. No socket kick: the device holds no token/socket
    // yet — it collects the bundle from its pairing-status poll after confirm.
    if (this.config.get('PAIRING_REQUIRE_CONFIRMATION', { infer: true })) {
      const phrase = generateVerificationPhrase();
      await this.pairing.stashVerificationPhrase(consumed.deviceId, phrase);
      this.logger.log(
        'event=screen_binding_verifying screen_id=' +
          screen.id +
          ' org_id=' +
          orgId +
          ' actor_user_id=' +
          userId +
          ' device_id=' +
          consumed.deviceId,
      );
      return {
        screenId: screen.id,
        bound: false,
        verification: { deviceId: consumed.deviceId, phrase },
      };
    }

    // Re-shape to the public union: the internal `bundle` (device-auth direct
    // delivery only, null here) must never leak into the HTTP payload.
    const completed = await this.completeBind(
      orgId,
      userId,
      screen,
      consumed.deviceId,
      meta,
      false,
      false,
      ownership,
    );
    return { screenId: completed.screenId, bound: completed.bound };
  }

  /**
   * PHASE 2 of mutual-confirmation pairing (pairing-redesign P2.1). The operator
   * confirms the verification phrase shown on the physical screen matches the
   * one the dashboard displayed; this mints the screen token + stamps the owner
   * IN THE SAME save and stashes the claim for the polling device to collect.
   *
   * Gated on a still-live `devphrase:<deviceId>` (consumed here, single-use): a
   * confirm with no live phrase — expired, never started, or already confirmed —
   * is rejected with 409 BEFORE any token is minted. Tenant- + claim-scoped via
   * `findOne` (404s a foreign screen). Roles are enforced at the controller.
   *
   * No socket kick: the device has no token/socket until it collects the claim
   * on its next pairing-status poll.
   */
  async confirmBinding(
    orgId: string,
    userId: string,
    screenId: string,
    deviceId: string,
    meta: { ip: string | null; userAgent: string | null },
    ownership?: ScreenOwnershipScope,
  ): Promise<{ screenId: string; bound: true }> {
    // Row first, gate second (see regeneratePairingCode) — the per-screen
    // `pairingLocked` override needs the loaded row; the gate still runs
    // BEFORE the phrase is consumed or any token is minted.
    const screen = await this.findOne(orgId, screenId, ownership);
    await this.assertPairingAllowed(orgId, ownership, screen);

    if (screen.tokenHash !== null) {
      // The screen was paired by another path between phase 1 and phase 2.
      // Drop the now-stale phrase so it can't be confirmed and force an unlock.
      await this.pairing.consumeVerificationPhrase(deviceId);
      this.logger.warn(
        'event=screen_binding_rejected reason=already_paired screen_id=' +
          screen.id +
          ' org_id=' +
          orgId +
          ' actor_user_id=' +
          userId +
          ' device_id=' +
          deviceId,
      );
      throw new ConflictException(
        'Screen is already paired. Unlock it before pairing a new device.',
      );
    }

    // Require — and consume — a live verification phrase. getdel makes this
    // single-use; a missing phrase (expired / never started / already confirmed)
    // is a 409 and NO token is minted (CK_screens_no_token_without_owner is
    // never approached on the rejection path).
    const hadPhrase = await this.pairing.consumeVerificationPhrase(deviceId);
    if (!hadPhrase) {
      this.logger.warn(
        'event=screen_binding_rejected reason=no_live_phrase screen_id=' +
          screen.id +
          ' org_id=' +
          orgId +
          ' actor_user_id=' +
          userId +
          ' device_id=' +
          deviceId,
      );
      throw new ConflictException(
        'No verification in progress for this device. The phrase may have expired — start pairing again.',
      );
    }

    // Same re-shape as bindDevice: keep the HTTP payload free of the internal
    // `bundle` field.
    const completed = await this.completeBind(
      orgId,
      userId,
      screen,
      deviceId,
      meta,
      true,
      false,
      ownership,
    );
    return { screenId: completed.screenId, bound: completed.bound };
  }

  /**
   * Batch finalize several pending mutual-confirmation bindings in one request
   * (pairing-redesign P2.1) — e.g. every tile of a video wall the operator
   * confirms in a single pass.
   *
   * Each `{ screenId, deviceId }` item runs the EXISTING single-item
   * {@link confirmBinding} verbatim (same token mint, same owner stamp, same
   * audit/claim side effects, same `assertPairingAllowed` pairing-lock gate, same
   * tenant- + claim-scoped `findOne`), so a successful item is byte-for-byte what
   * the single endpoint would produce — no duplicated logic.
   *
   * PER-ITEM ISOLATION: each item is wrapped in its own try/catch. One item
   * failing — bad/expired phrase (409), already paired (409), not found / foreign
   * org (404 → never leaks cross-tenant data), or pairing forbidden (403) —
   * NEVER aborts the others and never rolls back the items that already minted a
   * token. Results are returned in request order; a failure reduces to a stable,
   * client-safe message via the shared {@link describeBulkError} reducer.
   *
   * The HTTP cap (1..{@link MAX_BATCH_CONFIRM_BINDINGS}) is enforced at the DTO;
   * this method processes whatever list it is handed sequentially, mirroring the
   * bulk-runner's predictable fan-out.
   */
  async batchConfirmBinding(
    orgId: string,
    userId: string,
    confirmations: ReadonlyArray<{ screenId: string; deviceId: string }>,
    meta: { ip: string | null; userAgent: string | null },
    ownership?: ScreenOwnershipScope,
  ): Promise<BatchConfirmBindingResult> {
    const results: BatchConfirmBindingItemResult[] = [];
    for (const item of confirmations) {
      try {
        const confirmed = await this.confirmBinding(
          orgId,
          userId,
          item.screenId,
          item.deviceId,
          meta,
          ownership,
        );
        results.push({ screenId: item.screenId, bound: confirmed.bound });
      } catch (error: unknown) {
        // Per-item isolation: a forbidden / not-found / 409 on one item is its
        // OWN error and must not abort the rest. The message is the same
        // client-safe reduction the bulk endpoints use.
        results.push({
          screenId: item.screenId,
          bound: false,
          error: describeBulkError(error),
        });
      }
    }
    this.logger.log(
      'event=screen_batch_binding_confirmed org_id=' +
        orgId +
        ' actor_user_id=' +
        userId +
        ' total=' +
        confirmations.length +
        ' bound=' +
        results.filter((r) => r.bound).length,
    );
    return { results };
  }

  /**
   * No-code provisioning — create a screen FROM a consumed enrollment token and
   * immediately mint + bind a device token in one call (pairing-redesign P3.2).
   *
   * Used by the UNAUTHENTICATED player self-enroll endpoint (`POST /v1/player/enroll`)
   * after {@link EnrollmentTokenService.validateAndConsume} has already validated
   * the token and resolved the owning org. The org-authorization is the
   * enrollment token itself (an OWNER/ADMIN minted it), so the pairing
   * lock gate (`assertPairingAllowed`) is intentionally N/A here — enrollment
   * is an explicit org-authorized provision, not self-service code pairing.
   *
   * Steps:
   *  1. `create()` the screen (enforces the org's screen cap + slug allocation in
   *     a transaction); the throwaway pairing code it also issues just TTL-expires
   *     unused — we bind directly, never via that code.
   *  2. mint a fresh screen token, stamping `createdByUserId` (the enrollment
   *     token's minting actor) + `tokenHash` IN THE SAME save — the DB CHECK
   *     `CK_screens_no_token_without_owner` forbids a token without an owner.
   *  3. build + RETURN the identical `PairResponseDto` the player-api `pair()`
   *     returns — the player persists the token and boots straight to playback
   *     (no claim stash: the bundle is delivered synchronously in the response).
   *
   * `createdByUserId` is the user who MINTED the enrollment token — that operator
   * owns every screen provisioned through their link, exactly as the code issuer
   * owns a code-paired screen (Phase 4b ownership model).
   */
  async enrollScreen(
    orgId: string,
    createdByUserId: string,
    dto: CreateScreenDto,
    meta: { ip: string | null; userAgent: string | null },
    // Which org-authorized provision path minted this screen — switches only
    // the log event + audit metadata. `device_auth` = the TV sign-in flow's
    // "set up as a new screen" (the caller has already enforced the pairing
    // lock, which enrollment tokens are exempt from — see the docblock).
    source: 'enrollment' | 'device_auth' = 'enrollment',
  ): Promise<PairResponseDto> {
    const rawToken = generateScreenToken();
    let committed: { screen: Screen; organization: Organization };
    try {
      committed = await this.screenRepo.manager.transaction(async (manager) => {
        const { organization, ownership } = await this.lockScreenPairingAuthority(
          orgId,
          createdByUserId,
          manager,
          source === 'enrollment'
            ? [OrgRole.OWNER, OrgRole.ADMIN]
            : [OrgRole.OWNER, OrgRole.ADMIN, OrgRole.EDITOR],
        );
        // Enrollment is explicitly org-authorized and lock-exempt. Device-auth
        // self-service must still obey the held current org policy.
        if (source === 'device_auth' && organization.disableSelfServicePairing) {
          throw new ForbiddenException(
            'Pairing is locked for this workspace. The organization owner can unlock it in the organization settings.',
          );
        }
        await this.lockScreenOrganization(orgId, manager);
        if (!this.screenQuota)
          throw new InternalServerErrorException('Pairing quota admission is unavailable');
        await this.screenQuota.assertCanPairWithinQuota(orgId, manager);
        const { screen } = await this.create(orgId, dto, createdByUserId, ownership, manager);
        screen.isSample = false;
        screen.tokenHash = hashToken(rawToken);
        screen.tokenIssuedAt = new Date();
        screen.createdByUserId = createdByUserId;
        screen.lastIp = meta.ip;
        screen.userAgent = meta.userAgent;
        return { screen: await manager.getRepository(Screen).save(screen), organization };
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'enrollScreen');
    }
    const { screen, organization } = committed;

    this.logger.log(
      'event=' +
        (source === 'device_auth' ? 'screen_provisioned_device_auth' : 'screen_enrolled') +
        ' screen_id=' +
        screen.id +
        ' org_id=' +
        orgId +
        ' actor_user_id=' +
        createdByUserId,
    );

    // Best-effort audit row for the no-code provision. Fire-and-forget: a write
    // failure is logged but never propagates (the token is already minted).
    await this.recordPairingAudit({
      orgId,
      actorUserId: createdByUserId,
      action: AuditAction.SCREEN_DEVICE_BOUND,
      screenId: screen.id,
      screenName: screen.name,
      metadata: source === 'device_auth' ? { deviceAuth: true } : { enrolled: true },
    });

    // Build the identical PairResponseDto the player-api pair() returns and hand
    // it back synchronously — the player persists the token immediately.
    const resolved = await this.resolveActiveContentForScreen(orgId, screen.id);
    const config = await this.playerConfigBuilder.buildFromResolved(screen, organization, resolved);
    return {
      screen: this.playerConfigBuilder.toScreenResponse(screen),
      token: rawToken,
      config,
    };
  }

  /**
   * Shared tail for both the immediate bind (flag OFF) and the confirmed bind
   * (flag ON, phase 2): mint the screen token, stamp `createdByUserId` +
   * `tokenHash` IN THE SAME save (CK_screens_no_token_without_owner), build the
   * PairResponseDto, and stash it under the deviceId for the polling device to
   * collect once. Identical to the legacy single-call body — extracted so the
   * two-phase path reuses it verbatim and the flag-OFF behaviour is unchanged.
   */
  private async completeBind(
    orgId: string,
    userId: string,
    screen: Screen,
    deviceId: string,
    meta: { ip: string | null; userAgent: string | null },
    // P2.2 — which path minted the token, so the audit row uses the right
    // action: the immediate bind logs SCREEN_DEVICE_BOUND; the second phase of
    // the mutual-confirmation handshake logs SCREEN_BINDING_CONFIRMED.
    viaConfirmation = false,
    // Device-auth (TV sign-in): the CALLER is the device itself, so the bundle
    // is returned synchronously instead of stashed for a pairing-status poll.
    // `bundle` is non-null exactly when this is true.
    deliverDirectly = false,
    ownership?: ScreenOwnershipScope,
  ): Promise<{ screenId: string; bound: true; bundle: PairResponseDto | null }> {
    // Load the org for the config payload BEFORE mutating the screen, so a
    // missing org fails fast without leaving the device code burned for
    // nothing material (it is single-use, but the operator can re-scan a
    // fresh code; the screen stays unpaired).
    const organization = await this.organizations.findById(orgId);

    // Capture the PRIOR claim holder before we overwrite it. On a re-bind of a
    // previously-claimed-then-released screen this is the earlier owner; the
    // audit trail records it as the "code issuer" only when it differs from the
    // confirmer, keeping the trail honest (redesign §7 #5).
    let priorOwnerUserId: string | null = null;

    const rawToken = generateScreenToken();
    // ADR 172 adopt-on-pair: remember whether this mint promotes a sample
    // placeholder, so the adoption is logged only after the commit succeeds.
    let adoptedFromSample = false;

    try {
      // Quota gate + mint in ONE transaction under the per-org advisory lock: a
      // bind mints a token, so it consumes a paired-display slot. The cap is
      // asserted FIRST — before the token fields are even stamped on the in-
      // memory entity — so an over-cap rejection (Forbidden/PlanLimitError)
      // leaves the row completely untouched and writes nothing. Note the gate
      // counts the screen being adopted correctly at the boundary: while still
      // `isSample`/unpaired it is NOT in the paired count, so an at-cap org is
      // refused and an under-cap org lands exactly at `current + 1 <= limit`.
      screen = await this.screenRepo.manager.transaction(async (manager) => {
        await this.screenQuota?.assertCanPairWithinQuota(orgId, manager);
        // The code/phrase and configuration reads above can yield to another
        // bind or claim change. Recheck the current target under a row lock
        // after the existing org quota lock, before minting a participation token.
        const current = await this.findOne(orgId, screen.id, ownership, manager);
        await this.assertPairingAllowed(orgId, ownership, current);
        if (current.tokenHash !== null) {
          throw new ConflictException(
            'Screen is already paired. Unlock it before pairing a new device.',
          );
        }
        priorOwnerUserId = current.createdByUserId;
        adoptedFromSample = current.isSample;
        // ADR 172 — adopt-on-pair: a device pairing to a sample placeholder
        // PROMOTES it to a real screen in the SAME save as the token mint, so
        // a paired screen can never sit outside the quota count as a sample or
        // be deleted by "Clear samples" while a live device holds its token.
        current.isSample = false;
        current.tokenHash = hashToken(rawToken);
        // Stamp the issue clock for the WS gateway's MAX_TOKEN_AGE_DAYS check.
        current.tokenIssuedAt = new Date();
        // REQUIRED in the SAME save as tokenHash — the DB CHECK constraint
        // CK_screens_no_token_without_owner forbids a token without an owner.
        current.createdByUserId = userId;
        current.lastIp = meta.ip;
        current.userAgent = meta.userAgent;
        // Status stays `pairing` until the first WS heartbeat flips it to
        // online, mirroring the legacy player-api pair() path.
        return manager.getRepository(Screen).save(current);
      });
    } catch (error: unknown) {
      // A cap rejection (ForbiddenException) must surface unchanged; only true
      // persist failures are wrapped.
      if (error instanceof HttpException) {
        throw error;
      }
      throw this.wrapPersistError(error, 'bindDevice');
    }

    if (adoptedFromSample) {
      this.logger.log(
        'event=screen_sample_adopted_on_pair screen_id=' + screen.id + ' org_id=' + orgId,
      );
    }

    this.logger.log(
      'event=screen_device_bound screen_id=' +
        screen.id +
        ' org_id=' +
        orgId +
        ' actor_user_id=' +
        userId +
        ' device_id=' +
        deviceId,
    );

    // Build the identical PairResponseDto the player-api pair() returns, then
    // either hand it back synchronously (device-auth: the device IS the
    // caller) or stash it under the deviceId for the polling device to
    // collect once.
    const resolved = await this.resolveActiveContentForScreen(orgId, screen.id);
    const config = await this.playerConfigBuilder.buildFromResolved(screen, organization, resolved);
    const bundle: PairResponseDto = {
      screen: this.playerConfigBuilder.toScreenResponse(screen),
      token: rawToken,
      config,
    };
    if (!deliverDirectly) {
      await this.pairing.stashClaim(deviceId, bundle);
    }

    // P2.2 — best-effort audit row for the bind. Fire-and-forget: a write
    // failure is logged but never propagates (the token is already minted +
    // stashed, the bind has succeeded).
    const bindMetadata: AuditLogMetadata = { deviceId };
    if (priorOwnerUserId !== null && priorOwnerUserId !== userId) {
      bindMetadata.priorClaimHolderUserId = priorOwnerUserId;
    }
    await this.recordPairingAudit({
      orgId,
      actorUserId: userId,
      action: viaConfirmation
        ? AuditAction.SCREEN_BINDING_CONFIRMED
        : AuditAction.SCREEN_DEVICE_BOUND,
      screenId: screen.id,
      screenName: screen.name,
      metadata: bindMetadata,
    });

    return {
      screenId: screen.id,
      bound: true,
      bundle: deliverDirectly ? bundle : null,
    };
  }

  // ===========================================================================
  // Device-auth sign-in (TV device-code flow) — SECURITY.md I-38.
  //
  // The approve runs under the normal tenant guard stack (dashboard roles);
  // the list + bind run under the short-lived device-claim session the
  // approval minted. Every arm reuses the existing pairing invariants: the
  // I-33 pairing-lock gate, the paired-display quota transaction, the
  // ownership claim scope, adopt-on-pair, and the pairing audit trail.
  // ===========================================================================

  /**
   * Approve a device-auth request shown on a TV. Normalizes + consumes the
   * user code, pins the approver's org + user into the device-claim session.
   * A failed approve (unknown/expired code) feeds the SAME per-code + global
   * failure budgets as pairing exchanges, burning the code on over-cap — an
   * authenticated member cannot brute-walk user codes any faster than an
   * anonymous device can walk pairing codes.
   *
   * Org-wide pairing lock (I-33): approval is the entry into a bind, so a
   * locked org refuses it up front — with no screen row yet, the org default
   * alone decides (a per-screen override is enforced again at bind).
   */
  async approveDeviceAuthRequest(orgId: string, userId: string, userCode: string): Promise<void> {
    const organization = await this.organizations.findById(orgId);
    if (organization.disableSelfServicePairing) {
      this.logger.warn(
        'event=device_auth_blocked_locked org_id=' + orgId + ' actor_user_id=' + userId,
      );
      throw new ForbiddenException(
        'Pairing is locked for this workspace. The organization owner can unlock it in the organization settings.',
      );
    }

    const approved = await this.pairing.approveDeviceAuth(
      userCode,
      orgId,
      userId,
      organization.name,
    );
    if (approved) {
      return;
    }

    // Failed approve: same budget discipline as a failed pairing exchange.
    const attempt = await this.pairing.recordFailedAttempt(userCode);
    const global = await this.pairing.recordGlobalFailure();
    if (attempt.overCap || global.overCap) {
      await this.pairing.invalidateCode(userCode);
      throw new HttpException(
        'Too many attempts for this code. A new code is required.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    throw new BadRequestException(
      'Invalid or expired code. Check the code on the screen and try again.',
    );
  }

  /**
   * The on-TV picker's rows: this org's unpaired screens, under the SAME
   * Phase 4b claim scope as `findOne` (owned-or-unclaimed for the approving
   * user) so every listed row is one the bind below will actually accept.
   * Capped at 50 by name order — a fleet with more unpaired screens than that
   * provisions via enrollment tokens, not a TV remote.
   */
  async listClaimableForDeviceAuth(
    orgId: string,
    userId: string,
  ): Promise<DeviceAuthClaimableScreen[]> {
    const rows = await this.screenRepo
      .createQueryBuilder('s')
      .where('s.organizationId = :orgId', { orgId })
      .andWhere('s.tokenHash IS NULL')
      .andWhere('(s.createdByUserId = :userId OR s.createdByUserId IS NULL)', { userId })
      .orderBy('s.name', 'ASC')
      .take(50)
      .getMany();
    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      resolutionW: s.resolutionW,
      resolutionH: s.resolutionH,
      isSample: s.isSample,
    }));
  }

  /**
   * Bind THIS display (the device-auth session holder) to an existing
   * unpaired screen. Runs the full pairing invariant stack — claim-scoped
   * `findOne` (404s a foreign/other-owner row), the I-33 pairing-lock gate
   * (per-screen override ?? org default), the already-paired refusal, and the
   * quota-gated mint via {@link completeBind} — and returns the token bundle
   * synchronously (the device is the caller; nothing is stashed).
   */
  async claimScreenViaDeviceAuth(
    orgId: string,
    userId: string,
    screenId: string,
    deviceId: string,
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<PairResponseDto> {
    const ownership: ScreenOwnershipScope = { userId, isSuperAdmin: false };
    const screen = await this.findOne(orgId, screenId, ownership);
    await this.assertPairingAllowed(orgId, ownership, screen);
    if (screen.tokenHash !== null) {
      this.logger.warn(
        'event=device_auth_bind_rejected reason=already_paired screen_id=' +
          screen.id +
          ' org_id=' +
          orgId +
          ' actor_user_id=' +
          userId,
      );
      throw new ConflictException(
        'Screen is already paired. Unlock it before pairing a new device.',
      );
    }
    const completed = await this.completeBind(
      orgId,
      userId,
      screen,
      'devauth:' + deviceId,
      meta,
      false,
      true,
      ownership,
    );
    if (!completed.bundle) {
      // deliverDirectly:true guarantees a bundle; this is a programming error,
      // not a runtime condition.
      throw new InternalServerErrorException('Device-auth bind produced no bundle');
    }
    return completed.bundle;
  }

  /**
   * Provision a brand-new screen for the device-auth session holder and bind
   * this display to it in one step (the TV picker's "set up as a new screen").
   * Enforces the org-wide pairing lock FIRST — `enrollScreen` deliberately
   * skips the I-33 gate for enrollment tokens, but device-auth is self-service
   * pairing and must not sidestep a lockdown. A missing name gets the same
   * server default as enrollment (remote-only TVs have no text input).
   */
  async provisionScreenViaDeviceAuth(
    orgId: string,
    userId: string,
    name: string | undefined,
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<PairResponseDto> {
    const organization = await this.organizations.findById(orgId);
    if (organization.disableSelfServicePairing) {
      this.logger.warn(
        'event=device_auth_blocked_locked org_id=' + orgId + ' actor_user_id=' + userId,
      );
      throw new ForbiddenException(
        'Pairing is locked for this workspace. The organization owner can unlock it in the organization settings.',
      );
    }
    const resolvedName =
      typeof name === 'string' && name.trim().length > 0
        ? name.trim()
        : 'Screen ' + new Date().toISOString().slice(0, 16).replace('T', ' ');
    return this.enrollScreen(orgId, userId, { name: resolvedName }, meta, 'device_auth');
  }

  /**
   * Explicit two-step unlock for a paired screen. Revokes the participation
   * token, kicks the live player socket, and leaves the screen in `pairing`
   * status with no code issued — the operator decides separately whether to
   * generate a fresh pairing code via {@link regeneratePairingCode}.
   *
   * Idempotent: calling on an already-unlocked screen returns the screen
   * unchanged and emits no kick. Errors from the kick path are logged and
   * swallowed so a flaky socket layer cannot keep a screen locked.
   */
  async unlockScreen(
    orgId: string,
    id: string,
    actorUserId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<Screen> {
    let committed: { saved: Screen; changed: boolean };
    try {
      committed = await this.withLockedScreen(orgId, id, ownership, async (screen, manager) => {
        if (screen.tokenHash === null) return { saved: screen, changed: false };
        screen.tokenHash = null;
        screen.tokenIssuedAt = null;
        screen.status = ScreenStatus.PAIRING;
        return { saved: await manager.getRepository(Screen).save(screen), changed: true };
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'unlockScreen');
    }
    const { saved } = committed;
    if (!committed.changed) {
      this.logger.log('unlockScreen: screen ' + saved.id + ' already unlocked (org ' + orgId + ')');
      return saved;
    }

    try {
      this.gateway.kickPlayerSocket(saved.id, 'unlocked');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn('unlockScreen: kick failed for ' + saved.id + ': ' + err.message);
    }

    this.logger.warn(
      'event=screen_unlocked screen_id=' +
        saved.id +
        ' org_id=' +
        orgId +
        ' actor_user_id=' +
        actorUserId,
    );
    return saved;
  }

  /**
   * Force-rotate a screen's participation token (launch-audit lever). Wipes
   * the current `tokenHash` + `tokenIssuedAt`, flips status back to
   * `pairing`, and issues a fresh pairing code so the operator can re-link
   * the physical screen. Functionally equivalent to
   * {@link regeneratePairingCode} but logs the explicit revocation
   * intent and is exposed as a dedicated admin endpoint
   * (`POST /v1/screens/:id/rotate-token`) so audit trails can grep for
   * `event=screen_token_rotated`.
   *
   * The live player socket (if any) is proactively kicked via the gateway
   * so the displaced device returns to its pairing screen within
   * milliseconds rather than waiting for its next HTTP poll to 401.
   */
  async rotateToken(
    orgId: string,
    id: string,
    actorUserId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<PairingChallenge> {
    let committed: { screen: Screen; hadToken: boolean };
    try {
      committed = await this.withLockedScreen(
        orgId,
        id,
        ownership,
        async (screen, manager) => {
          const hadToken = screen.tokenHash !== null;
          // Re-pairing a held slot remains allowed at the cap. A released slot
          // is gated under the same org lock and manager as the reset write.
          if (!hadToken) await this.screenQuota?.assertCanPairWithinQuota(orgId, manager);
          screen.tokenHash = null;
          screen.tokenIssuedAt = null;
          screen.status = ScreenStatus.PAIRING;
          // Preserve the current claim; rotation is not a release.
          return { screen: await manager.getRepository(Screen).save(screen), hadToken };
        },
        true,
      );
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'rotateToken');
    }
    const { screen, hadToken } = committed;

    if (hadToken) {
      try {
        this.gateway.kickPlayerSocket(screen.id, 'rotated');
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn('rotateToken: kick failed for ' + screen.id + ': ' + err.message);
      }
    }

    const issued = await this.pairing.issue(screen.id, orgId, actorUserId);
    this.logger.warn(
      'event=screen_token_rotated screen_id=' +
        screen.id +
        ' org_id=' +
        orgId +
        ' actor_user_id=' +
        actorUserId +
        ' had_token=' +
        String(hadToken),
    );
    return {
      code: issued.code,
      expiresAt: issued.expiresAt.toISOString(),
    };
  }

  /**
   * Phase 4b — release the per-client claim. Returns the screen to
   * the unclaimed pool: clears `createdByUserId`, the device token,
   * and the issue timestamp, kicks the live player socket (if any),
   * and leaves the row visible to every org member so a different
   * user can issue a fresh pairing code and re-claim it.
   *
   * Idempotent: releasing an already-released screen is a no-op
   * success. Only the current claim holder (or SUPER_ADMIN) reaches
   * this method — `findOne` with `ownership` 404s a foreign-claim
   * id first.
   */
  async releaseClaim(
    orgId: string,
    id: string,
    actorUserId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<Screen> {
    let committed: {
      saved: Screen;
      changed: boolean;
      hadToken: boolean;
      priorOwnerUserId: string | null;
    };
    try {
      committed = await this.withLockedScreen(orgId, id, ownership, async (screen, manager) => {
        const priorOwnerUserId = screen.createdByUserId;
        const hadToken = screen.tokenHash !== null;
        if (priorOwnerUserId === null && !hadToken) {
          return { saved: screen, changed: false, hadToken, priorOwnerUserId };
        }
        screen.createdByUserId = null;
        screen.tokenHash = null;
        screen.tokenIssuedAt = null;
        screen.status = ScreenStatus.PAIRING;
        return {
          saved: await manager.getRepository(Screen).save(screen),
          changed: true,
          hadToken,
          priorOwnerUserId,
        };
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'releaseClaim');
    }
    const { saved, hadToken, priorOwnerUserId } = committed;
    if (!committed.changed) {
      this.logger.log(
        'releaseClaim: screen ' + saved.id + ' already unclaimed (org ' + orgId + ')',
      );
      return saved;
    }

    if (hadToken) {
      try {
        this.gateway.kickPlayerSocket(saved.id, 'released');
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn('releaseClaim: kick failed for ' + saved.id + ': ' + err.message);
      }
    }

    this.logger.warn(
      'event=screen_released screen_id=' +
        saved.id +
        ' org_id=' +
        orgId +
        ' actor_user_id=' +
        actorUserId,
    );

    // P2.2 — best-effort audit row for the release. Fire-and-forget.
    const releaseMetadata: AuditLogMetadata = {};
    if (priorOwnerUserId !== null && priorOwnerUserId !== actorUserId) {
      releaseMetadata.priorClaimHolderUserId = priorOwnerUserId;
    }
    await this.recordPairingAudit({
      orgId,
      actorUserId,
      action: AuditAction.SCREEN_RELEASED,
      screenId: saved.id,
      screenName: saved.name,
      metadata: releaseMetadata,
    });
    return saved;
  }

  /**
   * Tenant guard for `screens.current_group_id`. The FK on that column
   * (`screens.current_group_id` → `screen_groups.id`, ON DELETE SET NULL)
   * carries NO organization component, so referential integrity alone would
   * let a caller-supplied group id from ANOTHER org stick. When `groupId` is
   * non-null we verify it belongs to `orgId` and 404 otherwise — mirroring the
   * `assignPlaylist` foreign-id 404. A null clears the assignment and needs no
   * check. Scoped existence query via `manager.query` (the `setKioskApp`
   * precedent) keeps this free of a cross-module dependency on the
   * screen-groups module.
   */
  private async assertGroupInOrg(
    orgId: string,
    groupId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    if (groupId === null) {
      return;
    }
    const rows = await (manager ?? this.screenRepo.manager).query<Array<{ id: string }>>(
      'SELECT id FROM screen_groups WHERE id = $1 AND organization_id = $2 LIMIT 1',
      [groupId, orgId],
    );
    if (!rows[0]) {
      throw new NotFoundException('Group ' + groupId + ' not found in this organization');
    }
  }

  /**
   * Assigns (or clears, with groupId=null) the current group for a screen.
   * The target group must belong to the same organization; that org scope is
   * enforced in the service layer by {@link assertGroupInOrg} (the FK has no
   * org component), which 404s a cross-tenant / missing group id.
   */
  async assignGroup(
    orgId: string,
    id: string,
    groupId: string | null,
    ownership?: ScreenOwnershipScope,
  ): Promise<Screen> {
    let saved: Screen;
    try {
      saved = await this.withLockedScreen(orgId, id, ownership, async (screen, manager) => {
        await this.assertGroupInOrg(orgId, groupId, manager);
        screen.currentGroupId = groupId;
        return manager.getRepository(Screen).save(screen);
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'assignGroup');
    }

    this.logger.log(
      'Screen ' + saved.id + ' group set to ' + (groupId ?? 'NULL') + ' in org ' + orgId,
    );
    return saved;
  }

  /**
   * Phase 6b-cont live binding: a design changed — propagate it to every
   * screen that shows it *through a composition* (design placed in a
   * composition, in a playlist, on a screen). Walks the reverse-dep index
   * `composition_design_refs` → each composition → its playlists → screens,
   * reusing the composition fan-out. Complements `notifyDesignUpdated`
   * (which only reaches legacy direct-design screens). The emit is gated by
   * REALTIME_LIVE_BINDING inside `notifyCompositionUpdated`; fire-and-log.
   *
   * `actorUserId` is the user who edited the design; it is threaded through so
   * the cascaded composition `entity:updated` events are attributed to the
   * real editor (Phase 6c). Open editors use this to recognise their own
   * cross-tab edits (refresh-without-toast) vs. a teammate's (toast).
   */
  async notifyDesignUpdatedViaCompositions(
    orgId: string,
    designId: string,
    actorUserId: string | null,
  ): Promise<void> {
    const rows = (await this.screenRepo.manager.query(
      `SELECT cdr."composition_id" AS "compositionId"
         FROM "composition_design_refs" cdr
         JOIN "compositions" c ON c."id" = cdr."composition_id"
        WHERE cdr."design_id" = $1
          AND c."organization_id" = $2`,
      [designId, orgId],
    )) as Array<{ compositionId: string }>;
    if (rows.length === 0) return;
    for (const { compositionId } of rows) {
      await this.playlistsLookup.notifyCompositionUpdated(orgId, compositionId, actorUserId);
    }
  }

  /**
   * Phase 6c — editor presence / external-update awareness. After a Design
   * or Composition mutation, broadcast a typed `entity:updated`
   * ({@link EditorEntityUpdate}) on the `/dashboard` namespace to every
   * client in the editing user's org room, so an open editor referencing
   * the same (kind, id) can surface a non-blocking "changed elsewhere"
   * hint and refresh its preview.
   *
   * Gated by REALTIME_LIVE_BINDING (default off): a strict no-op when the
   * flag is disabled, identical to the rest of the Phase 6 live-binding
   * stack. The actor name is resolved best-effort (a generic fallback on a
   * DB hiccup); `actorUserId === null` marks a system / worker-origin
   * change (`actor: null`). Always fire-and-log — this runs off the write
   * path and a gateway hiccup must never propagate to the editor's save.
   */
  async notifyEntityUpdated(
    orgId: string,
    kind: EditorEntityKind,
    id: string,
    actorUserId: string | null,
  ): Promise<void> {
    if (!this.config.get('REALTIME_LIVE_BINDING', { infer: true })) return;
    try {
      const actor: EditorEntityActor | null =
        actorUserId === null ? null : await this.gateway.resolveActorName(actorUserId);
      this.gateway.emitEntityUpdated(orgId, {
        kind,
        id,
        actor,
        at: new Date().toISOString(),
      });
      this.logger.log('Entity-updated broadcast: ' + kind + ' ' + id + ' in org ' + orgId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'notifyEntityUpdated failed for ' +
          kind +
          ' ' +
          id +
          ' in org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
    }
  }

  /**
   * Dispatches a command to the screen over the /screens WebSocket namespace.
   * Fire-and-forget from the HTTP caller's perspective: the controller returns
   * 202 Accepted after the event is emitted to every socket in `screen:<id>`.
   * If no player is connected the event is simply dropped — command reliability
   * is a Phase 3+ concern (offline-queue spec §9.4).
   */
  async sendCommand(
    orgId: string,
    id: string,
    command: ScreenCommand,
    issuedByUserId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<void> {
    // Ensure the screen exists in this tenant + claim before emitting.
    await this.findOne(orgId, id, ownership);
    const issuedAt = new Date().toISOString();
    this.gateway.emitCommand(id, { command, issuedAt, issuedByUserId });
    this.logger.log(
      'Dispatching command "' +
        command +
        '" to screen ' +
        id +
        ' for org ' +
        orgId +
        ' (issued by ' +
        issuedByUserId +
        ')',
    );
  }

  /**
   * Sweep online screens whose `last_seen_at` is older than the grace
   * threshold and flip them to offline in ONE `UPDATE … RETURNING` statement,
   * projecting exactly the fields the caller (OfflineGraceService) fans out
   * over WS + webhooks. The previous find-then-update pair cost two
   * round-trips per 30s sweep AND had a TOCTOU window: a heartbeat landing
   * between the SELECT and the UPDATE was flipped offline anyway — the
   * single statement's WHERE re-checks `status = online AND last_seen_at <
   * cutoff` at write time, so a freshly-beating screen can no longer be
   * stomped.
   */
  async markOfflineStale(olderThan: Date): Promise<OfflineFlippedScreen[]> {
    // RETURNING rows come back RAW from the driver — DB column names
    // (snake_case here), untouched by entity transformers.
    interface OfflineFlippedRow {
      id: string;
      organization_id: string;
      name: string;
      last_seen_at: Date | null;
    }
    let rows: OfflineFlippedRow[];
    try {
      const result = await this.screenRepo
        .createQueryBuilder()
        .update(Screen)
        .set({ status: ScreenStatus.OFFLINE })
        .where('status = :status', { status: ScreenStatus.ONLINE })
        .andWhere('last_seen_at < :olderThan', { olderThan })
        .returning(['id', 'organization_id', 'name', 'last_seen_at'])
        .execute();
      rows = (result.raw ?? []) as OfflineFlippedRow[];
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'markOfflineStale');
    }
    if (rows.length === 0) {
      return [];
    }
    this.logger.log(
      'Flipped ' +
        String(rows.length) +
        ' screen(s) to offline (stale > ' +
        olderThan.toISOString() +
        ')',
    );
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organization_id,
      name: row.name,
      lastSeenAt: row.last_seen_at,
    }));
  }

  /**
   * Interactive-kiosk layer — bind (or clear) the Kiosk App a screen runs as
   * its interactive overlay. The app rides in PlayerConfig, so we fire
   * `config:updated` to make the player refetch and pick up (or drop) the
   * overlay live. Org-scoped + per-client ownership like {@link assignPlaylist};
   * a cross-org app id 404s.
   */
  async setKioskApp(
    orgId: string,
    screenId: string,
    kioskAppId: string | null,
    ownership?: ScreenOwnershipScope,
  ): Promise<Screen> {
    let saved: Screen;
    try {
      saved = await this.withLockedScreen(orgId, screenId, ownership, async (screen, manager) => {
        if (kioskAppId !== null) {
          const rows = await manager.query<Array<{ id: string; site_id: string }>>(
            'SELECT id, site_id FROM kiosk_apps WHERE id = $1 AND organization_id = $2 LIMIT 1',
            [kioskAppId, orgId],
          );
          if (!rows[0]) {
            throw new NotFoundException(
              'Kiosk app ' + kioskAppId + ' not found in this organization',
            );
          }
          // A kiosk app is site-scoped. Binding one to a screen in a DIFFERENT site
          // would misroute that screen's orders/queue (both derived from
          // screen.siteId) and break catalog resolution (the app's menu lives in the
          // app's site). Require the app to belong to the screen's own site.
          if (rows[0].site_id !== screen.siteId) {
            throw new ConflictException(
              'Kiosk app ' +
                kioskAppId +
                ' belongs to a different site than screen ' +
                screenId +
                ". Choose an app from this screen's site, or clone the app to it.",
            );
          }
        }
        screen.currentKioskAppId = kioskAppId;
        return manager.getRepository(Screen).save(screen);
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setKioskApp');
    }
    // The kiosk app rides in PlayerConfig — tell the player to refetch config
    // so it picks up (or drops) the interactive overlay live.
    try {
      this.gateway.emitConfigUpdated(saved.id);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to emit config:updated (kiosk app) for screen ' + saved.id + ': ' + err.message,
        err.stack,
      );
    }
    this.logger.log(
      'Screen ' +
        saved.id +
        (kioskAppId ? ' bound to kiosk app ' + kioskAppId : ' kiosk app cleared') +
        ' in org ' +
        orgId,
    );
    return saved;
  }

  async assignPlaylist(
    orgId: string,
    screenId: string,
    playlistId: string | null,
    ownership?: ScreenOwnershipScope,
    transaction?: EntityManager,
  ): Promise<Screen> {
    if (transaction) {
      if (!transaction.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Assignment requires an active supplied transaction');
      const current = await this.findOne(orgId, screenId, ownership, transaction);
      const playlist = playlistId === null ? null : await this.playlistsLookup.findOne(orgId, playlistId, ownership, transaction);
      const saved = await this.persistPlaylistBinding(current, playlistId, transaction);
      saved.currentPlaylistName = playlist?.name ?? null;
      this.logger.log('Prepared screen ' + screenId + ' playlist binding inside caller transaction in org ' + orgId);
      return saved;
    }
    await this.findOne(orgId, screenId, ownership);

    let resolved: import('@vewport/shared-types').ResolvedPlaylist | null = null;
    let playlistName: string | null = null;
    if (playlistId !== null) {
      // Cross-user content rule (Phase 4b): the playlist must belong
      // to the saving user. We delegate ownership to PlaylistsService
      // by calling findOne(orgId, playlistId, ownership) — a foreign
      // playlist 404s. SUPER_ADMIN bypasses.
      await this.playlistsLookup.findOne(orgId, playlistId, ownership);
      resolved = await this.playlistsLookup.resolveForPlayer(orgId, playlistId);
      if (!resolved) {
        throw new NotFoundException('Playlist ' + playlistId + ' not found or empty');
      }
      playlistName = resolved.name;
    }

    // Phase 7: the playlist is the single content source — there is no
    // design / livestream slot left to clear.

    let saved: Screen;
    try {
      saved = await this.screenRepo.manager.transaction(async (manager) => {
        const current = await this.findOne(orgId, screenId, ownership, manager);
        // Recheck playlist ownership after external resolution and before the
        // binding write; the earlier screen snapshot is never persisted.
        if (playlistId !== null) {
          const playlist = await this.playlistsLookup.findOne(
            orgId,
            playlistId,
            ownership,
            manager,
          );
          playlistName = playlist.name;
        }
        return this.persistPlaylistBinding(current, playlistId, manager);
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'assignPlaylist');
    }
    // Surface the transient playlist name so the controller's DTO mapping
    // matches the read endpoints (or null when unassigning).
    saved.currentPlaylistName = playlistName;

    // Assignment changes the base binding. Delivery must still honor a current
    // blackout, emergency, schedule or org default after this save completes.
    await this.refreshPlaylistConsumer(
      orgId,
      saved.id,
      playlistId === null ? 'unassigned' : 'assigned',
    );

    this.logger.log(
      'Screen ' + saved.id + ' playlist set to ' + (playlistId ?? 'NULL') + ' in org ' + orgId,
    );
    return saved;
  }

  /**
   * P3 — one-call "put this content on a screen", for external AI agents.
   * Wraps a design OR a media asset into a fresh single-item playlist (the
   * design / media auto-wrap shims) and assigns it to the screen. Exactly one
   * of `designId` / `mediaId` must be supplied. Tenant + per-client ownership
   * enforced throughout (the screen, the design/media, and the assignment all
   * flow through org-scoped, ownership-aware lookups).
   */
  async publishContentToScreen(
    orgId: string,
    screenId: string,
    content: { designId?: string | null; mediaId?: string | null },
    userId: string,
    ownership?: ScreenOwnershipScope,
    transaction?: EntityManager,
    publication?: AgentPublicationAutoWrapAdmission,
  ): Promise<Screen> {
    if (publication && !transaction) throw new InternalServerErrorException('Reviewed publication requires its original transaction');
    if (transaction && !transaction.queryRunner?.isTransactionActive)
      throw new InternalServerErrorException('Publication requires an active supplied transaction');
    const hasDesign = typeof content.designId === 'string' && content.designId.length > 0;
    const hasMedia = typeof content.mediaId === 'string' && content.mediaId.length > 0;
    if (publication && !hasDesign) throw new BadRequestException('Reviewed publication currently requires a text design');
    if (hasDesign === hasMedia)
      throw new BadRequestException('Provide exactly one of designId or mediaId.');

    let saved: Screen;
    try {
      const persist = async (manager: EntityManager): Promise<Screen> => {
        const org = await manager
          .getRepository(Organization)
          .findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
        if (!org) throw new NotFoundException('Organization not found');
        if (org.suspendedAt)
          throw new ForbiddenException('Workspace is unavailable for publication');
        const screen = await this.findOne(orgId, screenId, ownership, manager);
        const playlist = await this.playlistsLookup.create(
          orgId,
          userId,
          { name: screen.name + ' — published' },
          manager,
        );
        await this.playlistsLookup.addItem(
          orgId,
          playlist.id,
          hasDesign
            ? { designId: content.designId as string }
            : { mediaId: content.mediaId as string },
          ownership,
          manager,
          publication,
        );
        const bound = await this.persistPlaylistBinding(screen, playlist.id, manager);
        const usedBytes = await this.storageUsage.usedBytes(orgId, manager);
        if (!Number.isSafeInteger(usedBytes) || usedBytes < 0)
          throw new InternalServerErrorException(
            'Storage accounting is unavailable; publication was rolled back',
          );
        const maximum = effectiveLimitsFor(org, this.softwareRights).maxStorage;
        const limitBytes =
          maximum >= Number.MAX_SAFE_INTEGER / (1024 * 1024)
            ? Number.MAX_SAFE_INTEGER
            : maximum * 1024 * 1024;
        if (!Number.isSafeInteger(limitBytes) || limitBytes < 0)
          throw new InternalServerErrorException(
            'Storage limit is unavailable; publication was rolled back',
          );
        if (usedBytes > limitBytes)
          throw new ForbiddenException({
            code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED,
            message: 'Workspace storage quota exceeded; publication was rolled back',
            details: { usedBytes, limitBytes },
          });
        bound.currentPlaylistName = playlist.name;
        return bound;
      };
      saved = transaction
        ? await persist(transaction)
        : await this.screenRepo.manager.transaction(persist);
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        'Single-screen publication failed in org ' + orgId,
        new Error('Sanitized publication transaction failure').stack,
      );
      throw new InternalServerErrorException(
        'Publication could not be committed. Inspect the screen before another request.',
      );
    }
    // Resolution/signing/notifications happen only after the aggregate commits.
    if (!transaction) {
      await this.refreshPlaylistConsumer(orgId, saved.id, 'assigned');
      this.logger.log(
        'Published content to screen ' +
          screenId +
          ' via playlist ' +
          saved.currentPlaylistId +
          ' in org ' +
          orgId,
      );
    } else {
      this.logger.log(
        'Prepared screen ' + screenId + ' publication inside caller transaction in org ' + orgId,
      );
    }
    return saved;
  }

  private async persistPlaylistBinding(
    screen: Screen,
    playlistId: string | null,
    manager: EntityManager,
  ): Promise<Screen> {
    if (!manager.queryRunner?.isTransactionActive)
      throw new InternalServerErrorException('Screen binding requires an active transaction');
    screen.currentPlaylistId = playlistId;
    return manager.getRepository(Screen).save(screen);
  }

  /**
   * Feature 5 helper — emit a `screen:content` dashboard event without ever
   * throwing into the caller's write path. The gateway emit is already a
   * no-op-if-uninit; we wrap it so a transient socket-layer error is logged
   * rather than propagated.
   */
  private emitScreenContentSafe(
    orgId: string,
    update: {
      screenId: string;
      currentPlaylistId: string | null;
      currentPlaylistName: string | null;
    },
  ): void {
    try {
      this.gateway.emitScreenContent(orgId, update);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to emit screen:content for screen ' +
          update.screenId +
          ' in org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
    }
  }

  /**
   * Set or clear the emergency takeover URL for a screen (Phase 4).
   *
   * When `url` is non-null the screen renders that URL full-screen and it
   * OVERRIDES every other content source (video-wall/schedule/livestream/
   * playlist/design) at resolver priority 0 until cleared. It is a panic
   * lever — deliberately OUTSIDE the design/playlist/livestream mutex, so
   * setting it leaves the underlying assignment untouched and clearing it
   * resumes whatever the resolver would otherwise pick.
   *
   * The non-null URL is run through BOTH SSRF guards the widgets/media
   * modules use — the static literal-host `isPublicUrl` check AND the runtime
   * `assertHostResolvesPublic` DNS-resolution check — so an operator cannot
   * point a screen at a private / loopback / link-local host, even via a
   * hostname that DNS-rebinds to an internal address. This URL is rendered
   * full-screen in the player browser (a priority-0 takeover), so player-side
   * SSRF (LAN players reaching cloud-metadata / RFC1918) matters. Tenant- and
   * per-client-ownership scoped via `findOne`. Audit-logged best-effort.
   */
  async setEmergencyOverride(
    orgId: string,
    screenId: string,
    url: string | null,
    actor: ScreenAuditActor,
    ownership?: ScreenOwnershipScope,
  ): Promise<Screen> {
    await this.findOne(orgId, screenId, ownership);

    if (url !== null) {
      if (!isPublicUrl(url)) {
        this.logger.warn(
          'Refused emergency-override for screen ' +
            screenId +
            ' in org ' +
            orgId +
            ': URL failed the public-host SSRF guard',
        );
        throw new BadRequestException(
          'Emergency override URL must be a public http(s) address (private, loopback, and link-local hosts are rejected)',
        );
      }
      // Second-line SSRF defence: reject a hostname that RESOLVES to a private
      // address (DNS rebinding / internal name), matching the widgets/media
      // import paths. Throws BadRequestException(PRIVATE_NETWORK_REJECTED).
      await assertHostResolvesPublic(url);
    }

    let saved: Screen;
    try {
      saved = await this.withLockedScreen(orgId, screenId, ownership, async (screen, manager) => {
        screen.emergencyOverrideUrl = url;
        return manager.getRepository(Screen).save(screen);
      });
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setEmergencyOverride');
    }
    // The override is outside the content mutex, so currentPlaylistId is
    // unchanged — re-hydrate the transient playlist name so the response
    // matches the read endpoints.
    await this.hydratePlaylistName(orgId, saved);

    // Perf 3.6 — the emit below only fires when the re-resolve yields a
    // payload; clearing the override on a screen with no underlying content
    // resolves to null and would skip the gateway funnel's invalidation.
    // Drop the fast-path ETag entry unconditionally. Never throws.
    void this.configEtagCache?.invalidateScreen(saved.id);

    // The override change must be pushed to the live player so the
    // takeover (or its removal) lands immediately rather than on the next
    // poll. resolveActiveContentForScreen already prioritises the
    // override; emit the freshly-resolved payload.
    const resolved = await this.resolveActiveContentForScreen(orgId, saved.id);
    if (resolved.payload) {
      this.emitContentUpdatedPayload(saved.id, resolved.payload);
    }

    // Best-effort audit entry — never blocks the mutation.
    await this.auditLog.record({
      organizationId: orgId,
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action:
        url === null ? AuditAction.EMERGENCY_OVERRIDE_CLEARED : AuditAction.EMERGENCY_OVERRIDE_SET,
      targetType: 'screen',
      targetId: saved.id,
      targetLabel: saved.name,
      metadata: url === null ? null : { emergencyOverrideUrl: url },
    });

    this.logger.log(
      'Screen ' +
        saved.id +
        ' emergency override ' +
        (url === null ? 'CLEARED' : 'SET') +
        ' in org ' +
        orgId +
        ' (actor ' +
        actor.userId +
        ')',
    );
    return saved;
  }

  /**
   * P2 — set or clear the org-broadcast alert pointer for ONE screen, reusing
   * the priority-0 override mechanism. When `alertId` is non-null the screen's
   * resolver returns the baked alert content (a `design` / `livestream`
   * payload); clearing it (`null`) restores the underlying content. The change
   * is pushed live over the SAME `content:updated` fan-out the single-screen
   * override uses — no parallel push path.
   *
   * Tenant-scoped via the `organization_id` clause on the targeted `update`.
   * Tolerant of a screen that vanished mid-broadcast (returns `false`, no
   * throw). Does NOT touch `emergencyOverrideUrl` — a pre-existing single-screen
   * URL override survives the alert and re-surfaces when the alert clears (the
   * resolver checks the alert pointer first, then the URL).
   *
   * No per-screen audit entry: the {@link AlertBroadcast} row IS the audit
   * record for the whole broadcast (one entry, not one-per-screen).
   */
  async setAlertOverride(
    orgId: string,
    screenId: string,
    alertId: string | null,
  ): Promise<boolean> {
    let affected = 0;
    try {
      const res = await this.screenRepo.update(
        { id: screenId, organizationId: orgId },
        { emergencyOverrideAlertId: alertId },
      );
      affected = res.affected ?? 0;
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'setAlertOverride');
    }
    if (affected === 0) {
      return false;
    }
    // Perf 3.6 — same unconditional drop as setEmergencyOverride: the emit
    // below is skipped when the re-resolve yields no payload (alert cleared
    // on an empty screen). The org-epoch bump in AlertsService is the
    // org-wide safety net; this keeps the per-screen entry precise.
    void this.configEtagCache?.invalidateScreen(screenId);

    // Push the takeover (or its removal) to the live player immediately.
    try {
      const resolved = await this.resolveActiveContentForScreen(orgId, screenId);
      if (resolved.payload) {
        this.emitContentUpdatedPayload(screenId, resolved.payload);
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'setAlertOverride: failed to re-resolve/emit for screen ' + screenId + ': ' + err.message,
      );
    }
    return true;
  }

  /**
   * P2 — clear the alert pointer on EVERY screen in `orgId` that currently
   * points at `alertId`, re-resolving + emitting each so the prior content is
   * restored live. Returns the number of screens cleared. Used by
   * `AlertsService.clear`/`expire` (manual clear + the auto-restore job).
   */
  async clearAlertPointersForAlert(orgId: string, alertId: string): Promise<number> {
    const screens = await this.screenRepo.find({
      where: { emergencyOverrideAlertId: alertId, organizationId: orgId },
      select: { id: true },
    });
    let cleared = 0;
    for (const s of screens) {
      const ok = await this.setAlertOverride(orgId, s.id, null);
      if (ok) cleared += 1;
    }
    this.logger.log(
      'Cleared alert ' + alertId + ' from ' + String(cleared) + ' screen(s) in org ' + orgId,
    );
    return cleared;
  }

  /**
   * P2 — count of screens currently overridden by `alertId` (org-scoped). Used
   * by the active-alert status endpoint to report live coverage.
   */
  async countScreensUnderAlert(orgId: string, alertId: string): Promise<number> {
    return this.screenRepo.count({
      where: { emergencyOverrideAlertId: alertId, organizationId: orgId },
    });
  }

  /**
   * P2 — the screen ids an `AlertScope.ALL` broadcast targets: EVERY screen in
   * the org, sample placeholders included (ADR 171). The priority-0 override
   * renders on any screen carrying the pointer. Since ADR 172 a device pairing
   * to a sample screen ADOPTS it (isSample flips false in the mint save), but
   * samples must still never be unreachable by an emergency broadcast: an
   * unpaired placeholder takes the pointer harmlessly and surfaces the
   * takeover on its dashboard Now Playing card, and legacy sample-with-token
   * rows from before the adoption rule may still exist. Video-wall member screens ARE included —
   * an emergency takeover must reach every panel, and the priority-0 override
   * sits above the video-wall arm so a member screen shows the full alert.
   * The admin org-suspension blackout fan-out
   * (admin-moderation.service.ts:388-395) deliberately shares this target set.
   */
  async listBroadcastTargetScreenIds(orgId: string): Promise<string[]> {
    const rows = await this.screenRepo.find({
      where: { organizationId: orgId },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * P2 — the subset of `ids` that exist in `orgId` (tenant-isolation filter for
   * an `AlertScope.SCREENS` broadcast). De-duplicated; order not significant.
   */
  async filterScreenIdsInOrg(orgId: string, ids: string[]): Promise<string[]> {
    const unique = Array.from(new Set(ids));
    if (unique.length === 0) return [];
    const rows = await this.screenRepo.find({
      where: { id: In(unique), organizationId: orgId },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * Lightweight "Now Playing" snapshot for the dashboard (Phase 4). Maps
   * the server-resolved content payload to {@link ScreenNowPlaying}.
   *
   * Sprint 4.1 follow-up: for a playlist source the player's heartbeat
   * playhead telemetry now supplies a heartbeat-grade (≤30s) position —
   * `currentItemIndex`, the current composition, and the `playhead` block
   * are overridden whenever the sample is FRESH (`lastSeenAt` within
   * {@link PLAYHEAD_STALE_AFTER_MS}) and its `itemId` still correlates
   * against the resolved playlist. The index-0 anchor remains the fallback
   * for stale/absent/uncorrelatable samples, and `advanceAt` is still
   * always null — the player advances on its own timer.
   *
   * Phase 3.3 remainder: the sample rides the Redis presence beat now
   * (the gateway/HTTP heartbeat paths no longer merge `playhead` into the
   * jsonb metadata column) — see {@link resolvePlayheadSource} for the
   * presence-first read + the `metadata.playhead` fossil fallback.
   *
   * Clock discipline (FX3b): `positionSec` is advanced to RESPONSE time on
   * the server clock (`elapsedMs` + the sample's age since `lastSeenAt`,
   * clamped at the item's bounded duration), so consumers get a
   * ready-to-render position. `reportedAt` remains in the payload for
   * display/debugging only — clients must never compare it against their
   * own clock (dashboard skew would hide or distort the progress UI);
   * freshness gating and extrapolation belong on the client's local
   * response-receipt timestamp.
   *
   * 404-gated via `findOne` first so a foreign-tenant / foreign-claim id
   * leaks no resolved content.
   */
  async getNowPlaying(
    orgId: string,
    screenId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<ScreenNowPlaying> {
    const screen = await this.findOne(orgId, screenId, ownership);
    // 4.2 — hand the already-fetched row to the resolver so this call issues
    // ONE screen SELECT, not two (the resolver core reuses it after an
    // id + orgId identity check).
    const resolved = await this.resolveActiveContentForScreen(orgId, screenId, {
      screen,
    });
    const payload = resolved.payload;

    // Default "nothing playing" shape; each arm below overrides the
    // fields it owns.
    const result: ScreenNowPlaying = {
      source: 'none',
      playlistId: null,
      playlistName: null,
      totalItems: 0,
      currentItemIndex: null,
      currentCompositionId: null,
      currentCompositionName: null,
      advanceAt: null,
      emergencyOverrideUrl: screen.emergencyOverrideUrl,
      activeScheduleId: resolved.scheduleId,
      activeScheduleName: null,
      playhead: null,
    };

    if (resolved.scheduleId) {
      // Best-effort schedule name — the resolver returns only the id.
      // `findOne` is org-scoped (tenant isolation) and throws on miss; we
      // swallow that so a renamed/deleted rule simply leaves the name
      // null rather than failing the read-only Now Playing card.
      const rule = await this.schedulesLookup
        .findOne(orgId, resolved.scheduleId)
        .catch((): null => null);
      result.activeScheduleName = rule ? rule.name : null;
    }

    if (!payload) {
      // Nothing resolved — but an override could still have produced a
      // livestream payload, handled below; this branch is the true
      // empty case.
      return result;
    }

    // Reuse the org-scoped active-alert identity resolver without hydrating
    // its design. A stale pointer must not label restored content emergency.
    // The idle path performs no additional alert read.
    if (screen.emergencyOverrideAlertId) {
      const alert = await this.resolveAlertOverride(orgId, screen.emergencyOverrideAlertId, false);
      const matches = alert && (
        (payload.kind === 'design' && alert.contentKind === 'design' && payload.designId === alert.contentId) ||
        (payload.kind === 'livestream' && alert.contentKind === 'livestream' && payload.url === alert.contentId)
      );
      if (matches) {
        result.source = 'emergency-override';
        return result;
      }
    }

    // Derive the source. The emergency override and a screen-level
    // livestream both surface as a `kind:'livestream'` payload, so we
    // disambiguate on the screen's own override field first.
    if (screen.emergencyOverrideUrl && payload.kind === 'livestream') {
      result.source = 'emergency-override';
      return result;
    }

    switch (payload.kind) {
      case 'playlist': {
        const playlist = payload.playlist;
        result.source = resolved.scheduleId ? 'schedule' : 'playlist';
        result.playlistId = payload.playlistId;
        result.playlistName = payload.playlistName;
        result.totalItems = playlist ? playlist.items.length : 0;
        if (playlist && playlist.items.length > 0) {
          // Anchor on the first item (the pre-telemetry fallback). The
          // resolved item is composition-based now (Phase 3 refactor).
          result.currentItemIndex = 0;
          const first = playlist.items[0];
          result.currentCompositionId = first.composition.id;
          result.currentCompositionName = first.composition.name;

          // Sprint 4.1 follow-up — fold in the player-reported playhead
          // when it is FRESH (server-stamped lastSeenAt, never the sample's
          // player-clock lastAdvanceAtMs) and still CORRELATES with the
          // resolved playlist (the playlist may have been edited since the
          // beat). Anything else keeps the index-0 anchor above. Phase 3.3
          // remainder: read Redis presence first, DB fossil as fallback.
          const { sample, lastSeenAt } = await this.resolvePlayheadSource(orgId, screen);
          const fresh =
            lastSeenAt !== null && Date.now() - lastSeenAt.getTime() <= PLAYHEAD_STALE_AFTER_MS;
          if (sample && fresh) {
            // Cheap path: the reported index still holds the reported item.
            // Fallback: the item moved (playlist reordered/edited) — find it.
            // A deleted item (idx -1) degrades to the anchor, never a wrong
            // item. A null itemId (never assigned) can match nothing.
            const idx =
              playlist.items[sample.index]?.id === sample.itemId
                ? sample.index
                : playlist.items.findIndex(
                    (item) => sample.itemId !== null && item.id === sample.itemId,
                  );
            if (idx >= 0) {
              const current = playlist.items[idx];
              result.currentItemIndex = idx;
              result.currentCompositionId = current.composition.id;
              result.currentCompositionName = current.composition.name;
              // Advance the reported elapsed to RESPONSE time — entirely on
              // the SERVER clock (the same clock that stamped `lastSeenAt`),
              // so the sample's up-to-65s heartbeat age is already folded in
              // when the payload leaves the API. Clamped at the item's
              // duration when bounded (mirrors the dashboard's render clamp)
              // so the position can never overshoot into the next item.
              // Clients must NOT do clock math against `reportedAt` (their
              // clock may be skewed against ours) — extrapolate only from
              // the locally-observed response receipt time.
              const ageMs = Math.max(0, Date.now() - lastSeenAt.getTime());
              const advancedSec = Math.max(0, Math.round((sample.elapsedMs + ageMs) / 1000));
              result.playhead = {
                itemIndex: idx,
                positionSec:
                  current.durationSeconds !== null
                    ? Math.min(advancedSec, current.durationSeconds)
                    : advancedSec,
                durationSec: current.durationSeconds,
                // Display/debug only — see the clock-skew note above.
                reportedAt: lastSeenAt.toISOString(),
              };
            }
          }
        }
        break;
      }
      case 'design': {
        result.source = resolved.scheduleId ? 'schedule' : 'design';
        break;
      }
      case 'livestream': {
        // A non-override livestream (screen-level or scheduled).
        result.source = resolved.scheduleId ? 'schedule' : 'livestream';
        break;
      }
      case 'videowall': {
        result.source = 'videowall';
        break;
      }
      case 'sleep': {
        // Feature 8 — the screen is asleep (blanked) for an active schedule
        // window. Always schedule-driven; the Now-Playing card surfaces the
        // dedicated `sleep` source so the dashboard can render a "Sleeping"
        // state rather than mislabelling it as "nothing playing".
        result.source = 'sleep';
        break;
      }
      default: {
        // Exhaustiveness guard — a new payload kind without a case here
        // is a compile error rather than a silent mis-mapping.
        const exhaustive: never = payload;
        throw new Error(
          'Unhandled content payload kind in getNowPlaying: ' + JSON.stringify(exhaustive),
        );
      }
    }

    return result;
  }

  /**
   * Phase 3.3 remainder — where the now-playing playhead comes from.
   *
   * Redis-first: the presence beat (written by the gateway/HTTP heartbeat
   * paths on EVERY beat) is the authoritative FRESH store. A present record
   * is authoritative INCLUDING its null playhead — that null is the player's
   * tombstone (non-playlist content), and falling back past it to a
   * `metadata.playhead` fossil would resurrect a stale position.
   *
   * Fallback — the legacy `screen.metadata.playhead` jsonb value + the DB
   * `lastSeenAt` — applies only when the record is ABSENT (pre-deploy row /
   * Redis flush / presence unbound in a test rig) or Redis errors (fail open
   * → exactly the historical DB behavior). Both sources run through the same
   * {@link parsePlayheadSample} narrowing and the same
   * {@link PLAYHEAD_STALE_AFTER_MS} freshness gate downstream, so junk or a
   * stale beat can never surface as a live position.
   */
  private async resolvePlayheadSource(
    orgId: string,
    screen: Screen,
  ): Promise<{ sample: PlayerPlayheadSample | null; lastSeenAt: Date | null }> {
    if (this.presence) {
      try {
        const beat = await this.presence.readBeat(orgId, screen.id);
        if (beat) {
          const lastSeenAt = new Date(beat.lastSeenAt);
          if (!Number.isNaN(lastSeenAt.getTime())) {
            return { sample: beat.playhead, lastSeenAt };
          }
        }
      } catch {
        // Redis error — already logged by ScreenPresenceService; fail open
        // to the DB fossil below.
      }
    }
    return {
      sample: parsePlayheadSample(screen.metadata ? screen.metadata['playhead'] : undefined),
      lastSeenAt: screen.lastSeenAt,
    };
  }

  /**
   * Fan-out helper: every screen whose RESOLVED content includes the given
   * playlist gets a `content:updated` with a freshly-resolved payload. Called
   * from PlaylistsService after any write that changes playback semantics
   * (item CRUD, reorder, defaults) — and, transitively, after a design / media
   * / composition edit reaches this playlist. Fire-and-log.
   *
   * A playlist reaches a SCREEN through either of the two content arms that
   * {@link resolveActiveContentForScreen} resolves over (in precedence order):
   *   1. an active/candidate SCHEDULE targeting the screen (or one of its
   *      groups) whose `content_type='playlist'` and `content_id` matches, OR
   *   2. the screen's own `currentPlaylistId`.
   *
   * It ALSO reaches every video wall whose content windows play it — but
   * wall panels are wall-native TILES, not screens, so those are notified
   * with ONE `config:updated` per wall room (see the `wallIds` fan-out
   * below), never per-device.
   *
   * Targeting only the direct arm (the historical behaviour) silently dropped
   * the update for schedule-bound screens, so a design edit never reached
   * them — they kept the OLD design. We collect the union of both arms
   * (tenant-scoped) and re-resolve each screen's CURRENT payload so the
   * player receives the correctly-shaped content rather than a bare playlist
   * payload it may not even render.
   */
  async notifyPlaylistUpdated(
    orgId: string,
    playlistId: string,
    reason: 'playlist-updated' | 'playlist-item-reordered',
  ): Promise<void> {
    // Scope the initiating content before collecting consumers. Hydration is
    // per screen below; a raw edited playlist is never a delivery fallback.
    try {
      await this.playlistsLookup.findOne(orgId, playlistId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to read playlist for fan-out in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      return;
    }

    const { screenIds, wallIds } = await this.collectScreensShowingPlaylist(orgId, playlistId);

    // Schedule-gap default screens (ADR 181 follow-up) — run BEFORE the
    // early-return below, because a playlist that is only the org default (no
    // direct / schedule / wall binding) would otherwise short-circuit here and
    // never reach its gap screens.
    await this.fanOutScheduleGapDefault(orgId, playlistId, screenIds, reason);

    if (screenIds.size === 0 && wallIds.size === 0) return;

    for (const screenId of screenIds) {
      await this.refreshPlaylistConsumer(orgId, screenId, reason);
    }
    this.logger.log(
      'Fanned out ' +
        reason +
        ' to ' +
        String(screenIds.size) +
        ' screen(s) for playlist ' +
        playlistId,
    );

    // Fork follow-up F1 — wall-native TILES: for every wall whose content
    // windows include this playlist, push one wall-room `config:updated` so
    // connected tiles refetch instantly instead of waiting for the config
    // poll / VIDEOWALL_TICK. Since the P7 cutover this is the ONLY path that
    // reaches a wall's panels; emitting to an empty room is a harmless no-op.
    for (const wallId of wallIds) {
      try {
        this.gateway.emitConfigUpdatedToWall(wallId);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to emit config:updated to wall room ' +
            wallId +
            ' for playlist ' +
            playlistId +
            ': ' +
            err.message,
          err.stack,
        );
      }
    }
    if (wallIds.size > 0) {
      this.logger.log(
        'Fanned out ' +
          reason +
          ' to ' +
          String(wallIds.size) +
          ' video-wall room(s) for playlist ' +
          playlistId,
      );
    }
  }

  /**
   * Schedule-gap default fan-out (ADR 181 follow-up). When the edited
   * `playlistId` IS the org's `defaultContentPlaylistId`, screens currently in
   * a GAP (enabled, no assigned `currentPlaylistId`) may be playing it via
   * resolver tier 2.5 — but their content identity is
   * `{scheduleId:null, contentKind:'playlist', contentId:default}`, which an
   * ITEM edit does NOT change, so the 60s ticker would never re-push. (A
   * SET/CLEAR/DELETE of the default DOES flip that identity tuple and
   * self-heals on the next tick — only item edits need this explicit push.)
   *
   * Gap screens get ONLY `content:updated` (the re-resolved player payload) —
   * NOT the `screen:content` FK/name event the bound loop emits, because a gap
   * screen's `currentPlaylistId` FK is genuinely null (it is not assigned to
   * this playlist, only falling back to it; emitting the FK would misreport the
   * assignment on the dashboard). `boundScreenIds` (already collected) are
   * skipped to avoid a double push. Tenant-scoped; never throws into the
   * caller (a failure here must not break the primary bound-screen fan-out).
   */
  private async fanOutScheduleGapDefault(
    orgId: string,
    playlistId: string,
    boundScreenIds: Set<string>,
    reason: 'playlist-updated' | 'playlist-item-reordered',
  ): Promise<void> {
    try {
      const org = await this.organizations.findById(orgId);
      if (org?.defaultContentPlaylistId !== playlistId) return;

      const gapCandidates = await this.screenRepo.find({
        where: {
          organizationId: orgId,
          enabled: true,
          currentPlaylistId: IsNull(),
        },
        select: { id: true },
      });

      let gapPushed = 0;
      for (const candidate of gapCandidates) {
        if (boundScreenIds.has(candidate.id)) continue;
        try {
          const active = await this.resolveActiveContentForScreen(orgId, candidate.id);
          // Only screens that ACTUALLY resolve to this playlist (truly in a gap
          // and served by the default) get the push; a screen that re-resolved
          // to its own winning arm (e.g. an active schedule) needs no refresh.
          if (active.payload?.kind === 'playlist' && active.payload.playlistId === playlistId) {
            this.gateway.emitContentUpdated(candidate.id, active.payload);
            gapPushed += 1;
          }
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.warn(
            'notifyPlaylistUpdated: failed to re-resolve/push schedule-gap default screen ' +
              candidate.id +
              ': ' +
              err.message,
          );
        }
      }

      if (gapPushed > 0) {
        this.logger.log(
          'Fanned out ' +
            reason +
            ' to ' +
            String(gapPushed) +
            ' schedule-gap default screen(s) for playlist ' +
            playlistId,
        );
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'notifyPlaylistUpdated: failed to fan out to schedule-gap default screens for playlist ' +
          playlistId +
          ': ' +
          err.message,
        err.stack,
      );
    }
  }

  /**
   * Collect the ids of every screen in `orgId` whose resolved content includes
   * `playlistId`, across the two screen content arms (schedule /
   * `currentPlaylistId`). Tenant-scoped throughout. Returns de-duplicated sets
   * — a screen reachable through both arms is notified once.
   *
   * Fork follow-up F1: alongside the screen ids, also returns `wallIds` — the
   * ids of every wall with a content window bound to this playlist. The caller
   * fans one wall-room `config:updated` per wall so wall-native tiles (which
   * are not `screens` rows) get the same instant push.
   */
  private async collectScreensShowingPlaylist(
    orgId: string,
    playlistId: string,
  ): Promise<{ screenIds: Set<string>; wallIds: Set<string> }> {
    const screenIds = new Set<string>();
    const wallIds = new Set<string>();

    // Direct `currentPlaylistId` binding.
    const direct = await this.screenRepo.find({
      where: { currentPlaylistId: playlistId, organizationId: orgId },
      select: { id: true },
    });
    for (const s of direct) screenIds.add(s.id);

    // Schedule binding. A schedule with content_type='playlist' and
    // content_id=playlistId targets either a single screen (target_id) or a
    // screen group (resolved through screen_group_members). Both are
    // org-scoped. We do NOT evaluate the schedule's time window here: the
    // per-screen re-resolution below decides the winning arm, and a screen
    // candidate for this playlist should refresh whenever its content might
    // depend on it.
    try {
      const scheduleRows = await this.screenRepo.manager.query<Array<{ id: string }>>(
        `SELECT DISTINCT sc.id
           FROM screens sc
           JOIN schedules s ON s.organization_id = sc.organization_id
          WHERE sc.organization_id = $1
            AND s.content_type = $2
            AND s.content_id = $3
            AND (
              (s.target_type = 'screen' AND s.target_id = sc.id)
              OR
              (s.target_type = 'screen_group' AND s.target_id IN (
                SELECT sgm.group_id
                  FROM screen_group_members sgm
                 WHERE sgm.screen_id = sc.id
              ))
            )`,
        [orgId, ScheduleContentType.PLAYLIST, playlistId],
      );
      for (const r of scheduleRows) screenIds.add(r.id);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'notifyPlaylistUpdated: failed to resolve schedule-bound screens for playlist ' +
          playlistId +
          ': ' +
          err.message,
        err.stack,
      );
    }

    // Video-wall content windows. A wall whose `zones` JSONB contains a
    // window with this `playlistId` projects it onto EVERY tile (a tile is a
    // viewport that shows whichever windows it overlaps). Tiles are reached
    // via ONE wall-room emit per wall, so only the wall ids are collected.
    try {
      const walls = await this.videoWallRepo.find({
        where: { organizationId: orgId },
        select: { id: true, zones: true },
      });
      for (const wall of walls) {
        const hasWindowForPlaylist = wall.zones.some((zone) => zone.playlistId === playlistId);
        if (hasWindowForPlaylist) wallIds.add(wall.id);
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'notifyPlaylistUpdated: failed to resolve playlist-bound video walls for playlist ' +
          playlistId +
          ': ' +
          err.message,
        err.stack,
      );
    }

    return { screenIds, wallIds };
  }

  /**
   * Emits a `kind='playlist', reason='unassigned', playlist=null` payload for
   * a single screen. Used by PlaylistsService.remove BEFORE deleting the
   * playlist row (after delete, the FK auto-nulls via ON DELETE SET NULL
   * but we've already lost the screenIds lookup).
   */
  async emitPlaylistUnassigned(orgId: string, screenId: string): Promise<void> {
    // ON DELETE SET NULL has already committed. A concurrent replacement or
    // an active higher-priority arm is authoritative, rather than a raw blank.
    await this.refreshPlaylistConsumer(orgId, screenId, 'unassigned');
  }

  /** Strict, abort-aware notification seam used only after a durable commit. */
  async notifyCommittedPublication(orgId: string, screenId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await this.screenRepo.manager.transaction('REPEATABLE READ', manager => this.resolveContentIdentityForScreen(orgId, screenId, {
      metadataSnapshot: { manager, at: new Date() },
    }));
    signal.throwIfAborted();
    await this.gateway.emitConfigUpdatedConfirmed(orgId, screenId, signal);
    signal.throwIfAborted();
  }

  /** Best-effort post-write notification; durable outbox/revision ordering is a separate gate. */
  private async refreshPlaylistConsumer(
    orgId: string,
    screenId: string,
    reason: PlaylistContentReason,
  ): Promise<void> {
    let screen: Screen;
    try {
      // This fresh, org-scoped read also joins the ACTUAL base playlist name.
      // Scheduled/effective content must never be reported as the stored FK.
      screen = await this.findOne(orgId, screenId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to read playlist consumer ' + screenId + ' in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      return;
    }
    this.emitScreenContentSafe(orgId, {
      screenId,
      currentPlaylistId: screen.currentPlaylistId,
      currentPlaylistName: screen.currentPlaylistName ?? null,
    });
    await this.configEtagCache?.invalidateScreen(screenId);
    try {
      const active = await this.resolveActiveContentForScreen(orgId, screenId, { screen });
      const payload: ScreenContentPayload =
        active.payload?.kind === 'playlist'
          ? { ...active.payload, reason: reason === 'unassigned' ? 'assigned' : reason }
          : (active.payload ?? {
              kind: 'playlist',
              playlist: null,
              playlistId: null,
              playlistName: null,
              assignedAt: new Date().toISOString(),
              reason: 'unassigned',
            });
      this.gateway.emitContentUpdated(screenId, payload);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to resolve/deliver playlist consumer ' +
          screenId +
          ' in org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      // Keep the last valid player content; request the authoritative config
      // instead of injecting the edited/base playlist over another winner.
      try {
        this.gateway.emitConfigUpdated(screenId);
      } catch (refreshError: unknown) {
        const err = refreshError instanceof Error ? refreshError : new Error(String(refreshError));
        this.logger.error(
          'Failed to request config refresh for screen ' + screenId + ': ' + err.message,
          err.stack,
        );
      }
    }
  }

  /**
   * Resolve the organization's IANA timezone (stored on
   * `Organization.settings.timezone`) for tenant-local schedule day-parting.
   * Defaults to `'UTC'` when unset, malformed, or when the org row cannot be
   * loaded — schedule resolution must never fail because of a timezone read.
   *
   * `preloadedOrg` (Performance Plan 3.1): when the caller already holds the
   * org row (the resolver core reuses the suspension-check load; the ticker
   * preloads per tick), no second lookup is performed.
   */
  private async resolveOrgTimeZone(orgId: string, preloadedOrg?: Organization): Promise<string> {
    try {
      const org = preloadedOrg ?? (await this.organizations.findById(orgId));
      const tz = org.settings?.['timezone'];
      return typeof tz === 'string' && tz.length > 0 ? tz : 'UTC';
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to resolve timezone for org ' + orgId + ', defaulting to UTC: ' + err.message,
      );
      return 'UTC';
    }
  }

  /**
   * Build a `ScreenContentPayload` for a screen using the layered
   * precedence (Phase 7): emergency override (0) > active schedule >
   * currentPlaylistId > null. Returns the payload plus the winning
   * schedule id (if any) and the next-boundary hint from the resolver.
   * (Video-wall content never resolves here — wall panels are wall-native
   * tiles served by the tile config path, not screens.)
   *
   * Thin wrapper over {@link resolveScreenContentCore} in hydrating mode —
   * the arm-selection logic lives ONLY in the core, shared with the
   * identity phase ({@link resolveContentIdentityForScreen}).
   */
  async resolveActiveContentForScreen(
    orgId: string,
    screenId: string,
    options?: ResolveScreenContentOptions,
  ): Promise<{
    payload: ScreenContentPayload | null;
    scheduleId: string | null;
    nextBoundaryAt: Date | null;
  }> {
    const resolved = await this.resolveScreenContentCore(orgId, screenId, true, options);
    return {
      payload: resolved.payload,
      scheduleId: resolved.scheduleId,
      nextBoundaryAt: resolved.nextBoundaryAt,
    };
  }

  /**
   * Identity phase of the two-phase content resolution (Performance Plan
   * 3.1). Computes the SAME {scheduleId, contentKind, contentId} tuple the
   * full resolver would emit — decided by the screen row, the org row
   * (suspension + timezone), the schedule candidates, and an id-only
   * playlist existence probe — WITHOUT loading playlist items, compositions,
   * or baked canvases. The 60s schedule ticker runs this every tick and
   * only pays for {@link resolveActiveContentForScreen} when the tuple
   * changed against its Redis snapshot.
   */
  async resolveContentIdentityForScreen(
    orgId: string,
    screenId: string,
    options?: ResolveScreenContentOptions,
  ): Promise<ScreenContentIdentity> {
    const resolved = await this.resolveScreenContentCore(orgId, screenId, false, options);
    return {
      scheduleId: resolved.scheduleId,
      contentKind: resolved.contentKind,
      contentId: resolved.contentId,
      nextBoundaryAt: resolved.nextBoundaryAt,
    };
  }

  /**
   * The change-detection id for a payload: design → designId, playlist →
   * playlistId, livestream → url, everything else (sleep / videowall /
   * absent) → null. This is THE mapping the schedule ticker's Redis
   * snapshot uses; the identity phase emits the same values by
   * construction, so the two phases can never disagree on this field.
   */
  static contentIdentityIdOf(payload: ScreenContentPayload | null): string | null {
    if (!payload) return null;
    switch (payload.kind) {
      case 'design':
        return payload.designId;
      case 'playlist':
        return payload.playlistId;
      case 'livestream':
        return payload.url;
      default:
        return null;
    }
  }

  /** The blank-the-display payload shared by the disabled / moderation / suspension / SLEEP arms. */
  private buildSleepPayload(): ScreenContentPayload {
    return {
      kind: 'sleep',
      assignedAt: new Date().toISOString(),
      reason: 'assigned',
    };
  }

  private buildPlaylistPayload(playlist: ResolvedPlaylist): ScreenContentPayload {
    return {
      kind: 'playlist',
      playlist,
      playlistId: playlist.id,
      playlistName: playlist.name,
      assignedAt: new Date().toISOString(),
      reason: 'assigned',
    };
  }

  /**
   * Playlist gate shared by the schedule arm and the currentPlaylistId
   * fallback. Full phase: the existing `resolveForPlayer` (whole player
   * graph — items, compositions, media). Identity phase: an id-only
   * existence probe mirroring `resolveForPlayer`'s ONLY null condition —
   * the org-scoped playlist row itself missing (an empty playlist still
   * resolves). Both phases require the same organization, so a foreign
   * reference falls through without exposing content. If they diverged, the ticker's
   * identity diff would disagree with the full resolve and re-push every
   * 60s tick.
   */
  private async gatePlaylistArm(
    orgId: string,
    playlistId: string,
    hydrate: boolean,
    manager?: EntityManager,
  ): Promise<{ id: string; resolved: ResolvedPlaylist | null } | null> {
    if (hydrate) {
      const resolved = await this.playlistsLookup.resolveForPlayer(orgId, playlistId);
      return resolved ? { id: resolved.id, resolved } : null;
    }
    const row = await (manager ?? this.screenRepo.manager).findOne(Playlist, {
      where: { id: playlistId, organizationId: orgId },
      select: { id: true },
    });
    return row ? { id: row.id, resolved: null } : null;
  }

  /**
   * Single arbiter for BOTH content-resolution phases (Performance Plan
   * 3.1). `hydrate=true` (the historical full path) builds the complete
   * `ScreenContentPayload`; `hydrate=false` (the ticker's identity phase)
   * walks the SAME arm-selection code but loads no playlist items /
   * compositions / canvases — for playlist arms it uses the id-only gate in
   * {@link gatePlaylistArm}. The identity fields are populated in both
   * modes and are, by construction, exactly the tuple the ticker diffs.
   *
   * `preloadedOrg` (both phases): the ticker loads each distinct org once
   * per tick; when provided (and org-id-matching — Rule 6), the suspension
   * check and timezone lookup reuse it instead of hitting Postgres per
   * screen.
   */
  private async resolveScreenContentCore(
    orgId: string,
    screenId: string,
    hydrate: boolean,
    options?: ResolveScreenContentOptions,
  ): Promise<ResolvedScreenContentInternal> {
    if (!orgId || !screenId) {
      throw new BadRequestException('Organization and screen are required');
    }
    const snapshot = options?.metadataSnapshot;
    const at = snapshot ? await this.assertMetadataSnapshot(snapshot, hydrate) : new Date();
    const manager = snapshot?.manager;
    const preloadedOrg = snapshot ? undefined : options?.org;
    // Performance Plan 4.2 — reuse a caller-preloaded screen row instead of
    // re-SELECTing it (getNowPlaying's findOne already fetched it). Only
    // honoured when the row's identity matches BOTH resolve arguments
    // (tenant isolation, Rule 6) — anything else pays the org-scoped lookup.
    const screen =
      !snapshot &&
      options?.screen &&
      options.screen.id === screenId &&
      options.screen.organizationId === orgId
        ? options.screen
        : await (manager?.getRepository(Screen) ?? this.screenRepo).findOne({
            where: { id: screenId, organizationId: orgId },
            select: snapshot
              ? {
                  id: true,
                  organizationId: true,
                  enabled: true,
                  moderationDisabledAt: true,
                  emergencyOverrideAlertId: true,
                  emergencyOverrideUrl: true,
                  currentPlaylistId: true,
                }
              : undefined,
          });
    if (!screen) {
      if (snapshot) throw new NotFoundException('Screen not found');
      return {
        payload: null,
        scheduleId: null,
        contentKind: null,
        contentId: null,
        nextBoundaryAt: null,
      };
    }
    let org: Organization | undefined =
      preloadedOrg && preloadedOrg.id === orgId ? preloadedOrg : undefined;
    if (manager) {
      org =
        (await manager.findOne(Organization, {
          where: { id: orgId },
          select: { id: true, suspendedAt: true, settings: true, defaultContentPlaylistId: true },
        })) ?? undefined;
      if (!org) throw new ConflictException('Content snapshot organization is unavailable');
    }

    // Operator "off" switch — a disabled screen renders nothing (the player
    // tears playback down to solid black), OVERRIDING every content arm below
    // including the emergency override. Disabling a screen must visibly take
    // effect on the device, not merely de-emphasise it in the dashboard. The
    // `sleep` payload is the existing "blank the display" signal.
    //
    // Platform moderation (Workstream E) rides the SAME blackout: a screen
    // moderation-disabled by Vewport staff resolves identically to
    // `enabled = false` — solid black, every arm below overridden — but only
    // platform staff can clear the moderation stamp.
    if (screen.enabled === false || screen.moderationDisabledAt != null) {
      return {
        payload: hydrate ? this.buildSleepPayload() : null,
        scheduleId: null,
        contentKind: 'sleep',
        contentId: null,
        nextBoundaryAt: null,
      };
    }

    // Platform moderation (Workstream E): a SUSPENDED org's screens black
    // out the same way — the suspension must reach the glass, not just the
    // dashboard. Resolved here (not only in the player-config builder) so
    // every push path that re-resolves content (schedule ticker, playlist
    // fan-out, alert clear) also lands on the blackout. A missing org row is
    // pathological (FK cascade would have removed the screen) — log and
    // fail open so a transient read error can never blank a healthy fleet.
    // The row loaded here (or preloaded by the ticker) is reused for the
    // timezone lookup below — one org read per resolve instead of two.
    try {
      org = org ?? (await this.organizations.findById(orgId));
      if (org.suspendedAt != null) {
        return {
          payload: hydrate ? this.buildSleepPayload() : null,
          scheduleId: null,
          contentKind: 'sleep',
          contentId: null,
          nextBoundaryAt: null,
        };
      }
    } catch (error: unknown) {
      if (snapshot) throw error;
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Suspension check failed while resolving content for screen ' +
          screenId +
          ' in org ' +
          orgId +
          ': ' +
          err.message,
      );
    }

    // 0a. Org-broadcast Emergency Alert arm (P2). When a screen carries an
    //     alert pointer, the BAKED alert content wins UNCONDITIONALLY over
    //     everything below — exactly like the single-screen URL override, and
    //     resolved into the SAME renderer inputs the live player already draws:
    //     a `design` payload (a template / message alert) or a `livestream`
    //     payload (a URL alert). Like the URL override it sits OUTSIDE the
    //     content mutex, so clearing the alert restores the underlying content.
    //     A pointer to a missing / no-longer-active alert (cleared, expired, or
    //     deleted) falls through to the URL / normal chain.
    //     Both phases share the SAME alert resolution: it is a single
    //     org-scoped row read that only happens when a pointer is set (never
    //     on the idle path), and sharing it guarantees the phases agree on
    //     active-vs-fallthrough.
    if (screen.emergencyOverrideAlertId) {
      const alertContent = await this.resolveAlertOverride(
        orgId,
        screen.emergencyOverrideAlertId,
        hydrate,
        manager,
      );
      if (alertContent) {
        return {
          ...alertContent,
          scheduleId: null,
          nextBoundaryAt: null,
        };
      }
    }

    // 0b. Single-screen Emergency-override arm (Phase 4). When set, the takeover
    //    URL wins UNCONDITIONALLY over everything below — video wall, schedule,
    //    livestream, playlist, design. It is rendered through the
    //    existing `kind:'livestream'` payload arm (full-screen URL) so
    //    the player needs no new branch. Outside the content mutex: it
    //    is a panic lever, not assigned content.
    if (screen.emergencyOverrideUrl) {
      return {
        payload: hydrate
          ? {
              kind: 'livestream',
              url: screen.emergencyOverrideUrl,
              assignedAt: new Date().toISOString(),
              reason: 'assigned',
            }
          : null,
        scheduleId: null,
        contentKind: 'livestream',
        contentId: screen.emergencyOverrideUrl,
        nextBoundaryAt: null,
      };
    }

    // 1. Schedule arm — winning schedule resolves to design or playlist.
    const candidates = await this.schedulesLookup.findCandidatesForScreen(orgId, screenId, manager);
    // Recurring day-parting windows describe the tenant's wall-clock office
    // hours, so the resolver evaluates them in the org's timezone (a
    // per-schedule override wins over this default). Skip the org lookup when
    // there are no candidates — UTC is fine for the empty path. The org row
    // from the suspension check above is reused, so this adds no query.
    const orgTimeZone =
      candidates.length > 0
        ? snapshot
          ? this.requireSnapshotTimeZone(org?.settings?.['timezone'])
          : await this.resolveOrgTimeZone(orgId, org)
        : 'UTC';
    if (snapshot) {
      for (const candidate of candidates) {
        if (candidate.timezone !== null) this.requireSnapshotTimeZone(candidate.timezone);
      }
    }
    const { winning, nextBoundaryAt } = this.scheduleResolver.resolveActive(
      candidates,
      at,
      orgTimeZone,
    );
    if (winning) {
      // Feature 8 — a SLEEP schedule blanks the screen for the duration of
      // its window. No content lookup: the player tears playback down and
      // renders solid black until `nextBoundaryAt`, at which point the next
      // tick re-resolves to the underlying playlist/content and the player
      // rebuilds cleanly. The sleep arm lives inside the schedule branch so
      // it sits at the same precedence as any other scheduled content
      // (emergency-override → schedule → currentPlaylistId).
      if (winning.contentType === ScheduleContentType.SLEEP) {
        return {
          payload: hydrate ? this.buildSleepPayload() : null,
          scheduleId: winning.id,
          contentKind: 'sleep',
          contentId: null,
          nextBoundaryAt,
        };
      }
      // Phase 7: a schedule resolves to either a livestream URL or a
      // playlist (the DESIGN content type was removed from the enum and
      // every design schedule was migrated to a playlist).
      if (winning.contentType === 'livestream') {
        // Scheduled livestream: the rule carries the URL in contentId.
        return {
          payload: hydrate
            ? {
                kind: 'livestream',
                url: winning.contentId,
                assignedAt: new Date().toISOString(),
                reason: 'assigned',
              }
            : null,
          scheduleId: winning.id,
          contentKind: 'livestream',
          contentId: winning.contentId,
          nextBoundaryAt,
        };
      }
      const gate = await this.gatePlaylistArm(orgId, winning.contentId, hydrate, manager);
      if (gate) {
        return {
          payload: gate.resolved ? this.buildPlaylistPayload(gate.resolved) : null,
          scheduleId: winning.id,
          contentKind: 'playlist',
          contentId: gate.id,
          nextBoundaryAt,
        };
      }
      // Unresolvable scheduled playlist → fall through, in BOTH phases (the
      // gate mirrors resolveForPlayer's null condition).
    }

    // 2. Playlist fallback — the single screen-level content source since
    //    Phase 7 (legacy direct design / livestream slots were dropped; a
    //    "just show one design / livestream" screen is backed by an
    //    auto-wrapped one-item playlist).
    if (screen.currentPlaylistId) {
      const gate = await this.gatePlaylistArm(orgId, screen.currentPlaylistId, hydrate, manager);
      if (gate) {
        return {
          payload: gate.resolved ? this.buildPlaylistPayload(gate.resolved) : null,
          scheduleId: null,
          contentKind: 'playlist',
          contentId: gate.id,
          nextBoundaryAt,
        };
      }
    }

    // 2.5. Org schedule-gap default content (ADR 181 follow-up). A screen that
    //      reaches here has no winning schedule AND no resolvable
    //      currentPlaylistId — it would otherwise render NOTHING (the terminal
    //      null below). If the org configured a default-content playlist, play
    //      it instead of blanking. This arm sits STRICTLY below the schedule
    //      (tier 1) and currentPlaylistId (tier 2) arms and only replaces the
    //      terminal null (tier 3): an active schedule (including a SLEEP
    //      window), an assigned+resolvable currentPlaylistId, an emergency
    //      override, and every blackout arm (disabled / moderated / suspended)
    //      all return ABOVE this point, so the default can never override
    //      operator-assigned or scheduled content across the live fleet.
    //      `org` is the row already loaded for the suspension/timezone check —
    //      no extra query on the hot idle path; it is `undefined` only if that
    //      load threw (logged), in which case we correctly skip to blank rather
    //      than crash. A deleted/unresolvable default gates to null (blank)
    //      too, mirroring the tier-2 degradation. `nextBoundaryAt` is carried
    //      through so a screen playing the default still re-resolves when the
    //      next schedule window opens.
    if (org?.defaultContentPlaylistId) {
      const gate = await this.gatePlaylistArm(
        orgId,
        org.defaultContentPlaylistId,
        hydrate,
        manager,
      );
      if (gate) {
        return {
          payload: gate.resolved ? this.buildPlaylistPayload(gate.resolved) : null,
          scheduleId: null,
          contentKind: 'playlist',
          contentId: gate.id,
          nextBoundaryAt,
        };
      }
    }

    // 3. Nothing assigned.
    return {
      payload: null,
      scheduleId: null,
      contentKind: null,
      contentId: null,
      nextBoundaryAt,
    };
  }

  private async assertMetadataSnapshot(
    snapshot: NonNullable<ResolveScreenContentOptions['metadataSnapshot']>,
    hydrate: boolean,
  ): Promise<Date> {
    if (
      hydrate ||
      !snapshot.manager.queryRunner?.isTransactionActive ||
      !(snapshot.at instanceof Date) ||
      !Number.isFinite(snapshot.at.getTime())
    ) {
      throw new InternalServerErrorException('Invalid metadata snapshot context');
    }
    // Copy before awaiting the database so a caller cannot move the clock.
    const at = new Date(snapshot.at.getTime());
    // PostgreSQL isolation is transaction-local; TypeORM exposes no typed
    // accessor. A fixed metadata query avoids trusting a caller's assertion.
    const rows: unknown = await snapshot.manager.query(
      "SELECT current_setting('transaction_isolation') AS isolation",
    );
    const row: unknown = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (
      typeof row !== 'object' ||
      row === null ||
      !('isolation' in row) ||
      (row.isolation !== 'repeatable read' && row.isolation !== 'serializable')
    ) {
      throw new InternalServerErrorException(
        'Metadata snapshot requires repeatable read or serializable isolation',
      );
    }
    return at;
  }

  private requireSnapshotTimeZone(value: unknown): string {
    // An unset organization zone means UTC by contract. A configured but
    // invalid zone must not silently change the meaning of an approval read.
    if (value === undefined || value === null) return 'UTC';
    if (typeof value !== 'string' || value.length === 0) {
      throw new ConflictException('Content snapshot timezone is invalid');
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
      return value;
    } catch {
      throw new ConflictException('Content snapshot timezone is invalid');
    }
  }

  /**
   * Kicks the `ScheduleTickerService` to evaluate the given screens
   * immediately instead of waiting for the next 60s tick. Called by
   * `SchedulesService` on any schedule write.
   */
  async notifyScheduleMaybeChanged(orgId: string, screenIds: string[]): Promise<void> {
    void orgId;
    this.scheduleTicker.requestScreenCheck(screenIds);
  }

  /**
   * P2 — build the ScreenContentPayload for an active alert pointer, or null
   * when the alert is missing / no longer ACTIVE (cleared, expired, deleted),
   * in which case the resolver falls through to the URL / normal chain.
   *
   * A URL alert resolves to a `livestream` payload (framed full-screen); a
   * design alert (chosen template or synthesized message) resolves to a
   * `design` payload carrying the BAKED DesignData — both are first-class
   * renderer inputs the live player already draws, so designer↔player parity
   * holds with no new player branch. `designId` is the ALERT id (stable across
   * resolves) so the schedule ticker's change-detector treats a persistent
   * alert as unchanged and does not re-emit churn every 60s.
   */
  private async resolveAlertOverride(
    orgId: string,
    alertId: string,
    hydrate: boolean,
    manager?: EntityManager,
  ): Promise<Pick<ResolvedScreenContentInternal, 'payload' | 'contentKind' | 'contentId'> | null> {
    const alert = await (manager?.getRepository(AlertBroadcast) ?? this.alertRepo).findOne({
      where: { id: alertId, organizationId: orgId },
      select: hydrate
        ? undefined
        : {
            id: true,
            status: true,
            contentKind: true,
            contentUrl: true,
            contentMediaUrl: true,
          },
    });
    if (!alert || alert.status !== AlertStatus.ACTIVE) {
      return null;
    }
    if (alert.contentKind === AlertContentKind.URL) {
      return {
        contentKind: 'livestream',
        contentId: alert.contentUrl,
        payload: hydrate
          ? {
              kind: 'livestream',
              url: alert.contentUrl,
              assignedAt: new Date().toISOString(),
              reason: 'assigned',
            }
          : null,
      };
    }
    if (alert.contentKind === AlertContentKind.MEDIA) {
      // Emergency media takeover — same `livestream` payload as a URL alert,
      // but carrying `withSound` so the player can play the `<video>`/HLS
      // source unmuted (with a muted fallback if the browser blocks it).
      return {
        contentKind: 'livestream',
        contentId: alert.contentMediaUrl,
        payload: hydrate
          ? {
              kind: 'livestream',
              url: alert.contentMediaUrl,
              withSound: alert.contentWithSound,
              assignedAt: new Date().toISOString(),
              reason: 'assigned',
            }
          : null,
      };
    }
    // DESIGN — a chosen alert template's canvas or a synthesized message layout.
    return {
      contentKind: 'design',
      contentId: alert.id,
      payload: hydrate
        ? {
            kind: 'design',
            design: alert.contentDesign,
            designId: alert.id,
            designName: alert.contentLabel,
            assignedAt: new Date().toISOString(),
            reason: 'assigned',
          }
        : null,
    };
  }

  /** Public hook for the ticker to emit an already-built payload. */
  emitContentUpdatedPayload(screenId: string, payload: ScreenContentPayload): void {
    try {
      this.gateway.emitContentUpdated(screenId, payload);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to emit content:updated for screen ' + screenId + ': ' + err.message,
        err.stack,
      );
    }
  }

  /**
   * Moderation fan-out (Workstream E): re-resolve each screen's CURRENT
   * content and push it to any connected player — the same emit the
   * single-screen enabled-toggle and the alert broadcast use. Called by
   * the admin moderation service after a screen blackout / org suspension
   * flips, so the change reaches the glass immediately rather than on the
   * next poll. Best-effort per screen: one socket hiccup never aborts the
   * rest of the fleet (or the moderation write, which has already
   * committed).
   */
  async pushResolvedContentToScreens(orgId: string, screenIds: string[]): Promise<void> {
    for (const screenId of screenIds) {
      try {
        const resolved = await this.resolveActiveContentForScreen(orgId, screenId);
        if (resolved.payload) {
          this.emitContentUpdatedPayload(screenId, resolved.payload);
        } else {
          this.gateway.emitConfigUpdated(screenId);
        }
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Moderation content push failed for screen ' +
            screenId +
            ' in org ' +
            orgId +
            ': ' +
            err.message,
        );
      }
    }
  }

  async findScreenIdsByPlaylistId(orgId: string, playlistId: string): Promise<string[]> {
    const rows = await this.screenRepo.find({
      where: { currentPlaylistId: playlistId, organizationId: orgId },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * Apply a bulk action to a batch of screens. Each id is fanned out over
   * the matching EXISTING single-item method (`assignPlaylist`,
   * `sendCommand`, `update`) inside its own try/catch — a per-id failure
   * (e.g. a screen that belongs to another tenant, or one already deleted)
   * does not abort or roll back the rest. Tenant isolation is unchanged:
   * every per-id call stays org-scoped exactly as the single-item path is.
   * The id-count cap is enforced upstream by the DTO's `@ArrayMaxSize`.
   */
  async bulkAction(
    orgId: string,
    ids: string[],
    action: ScreenBulkAction,
    issuedByUserId: string,
    playlistId: string | null,
    ownership?: ScreenOwnershipScope,
  ): Promise<BulkResult> {
    this.logger.log(
      'Bulk action "' +
        action +
        '" on ' +
        String(ids.length) +
        ' screen(s) in org ' +
        orgId +
        ' (issued by ' +
        issuedByUserId +
        ')',
    );

    let result: BulkResult;
    switch (action) {
      case ScreenBulkAction.ASSIGN_PLAYLIST:
        result = await runBulk(ids, (id) => this.assignPlaylist(orgId, id, playlistId, ownership));
        break;
      case ScreenBulkAction.FORCE_REFRESH:
        result = await runBulk(ids, (id) =>
          this.sendCommand(orgId, id, ScreenCommand.REFRESH, issuedByUserId, ownership),
        );
        break;
      case ScreenBulkAction.DISABLE:
        result = await runBulk(ids, (id) => this.update(orgId, id, { enabled: false }, ownership));
        break;
      case ScreenBulkAction.ENABLE:
        result = await runBulk(ids, (id) => this.update(orgId, id, { enabled: true }, ownership));
        break;
      default: {
        // Exhaustiveness guard — a new enum member without a case here
        // is a compile error rather than a silent no-op.
        const exhaustive: never = action;
        throw new Error('Unhandled screen bulk action: ' + String(exhaustive));
      }
    }

    this.logger.log(
      'Bulk action "' +
        action +
        '" completed in org ' +
        orgId +
        ': ' +
        String(result.succeeded.length) +
        ' succeeded, ' +
        String(result.failed.length) +
        ' failed',
    );
    return result;
  }

  /**
   * Populate the transient `currentPlaylistName` field on a screen entity
   * after a mutation. The mutation paths (`update`, `assignGroup`,
   * `assignPlaylist`, `setEmergencyOverride`, `regeneratePairingCode`)
   * return the persisted screen straight to the controller, which maps to
   * `ScreenResponseDto`. Hydrating here means the response is consistent
   * with the listing endpoints — no surprise nulls just because the client
   * mutated the screen instead of fetching it.
   *
   * The lookup pulls only the name column. If `currentPlaylistId` is null
   * (a freshly-paired or unassigned screen) we short-circuit. If the FK is
   * orphaned (playlist deleted out from under us) the lookup returns null
   * and we coerce to null on the entity — matching findAll/findOne.
   */
  private async hydratePlaylistName(orgId: string, screen: Screen): Promise<void> {
    if (screen.currentPlaylistId === null) {
      screen.currentPlaylistName = null;
      return;
    }
    const playlist = await this.screenRepo.manager.findOne(Playlist, {
      where: { id: screen.currentPlaylistId, organizationId: orgId },
      select: { name: true },
    });
    screen.currentPlaylistName = playlist?.name ?? null;
  }

  /**
   * Screen-capture (SA-16 / ST-11) — trigger a server-side recording of what a
   * deployed screen is showing over `durationSeconds`.
   *
   * Flow:
   *   1. Resolve + 404-gate the screen (tenant + per-client ownership).
   *   2. Clamp `durationSeconds` to the supported window.
   *   3. Refuse if the org is already over its storage quota — the same true
   *      footprint LimitsGuard's storage-kind gate uses, so a screen recording
   *      can never push an org past the cap it is billed for. ENTERPRISE /
   *      BUSINESS / unlimited orgs skip the count query.
   *   4. Reserve the recording row (`createPending`, source `'screen_capture'`)
   *      so the worker has a stable storage key + presigned upload URL.
   *   5. Mint a short-lived recorder grant scoped to THIS screen and build the
   *      kiosk player URL the headless worker will load.
   *   6. Enqueue the capture job. The worker (Stage 3) renders, records, PUTs
   *      the webm, and calls `finalize` — reusing the thumbnail/HLS/retention
   *      pipeline untouched.
   *
   * Returns the pending recording DTO (NO presigned upload URL — that is for
   * the worker only, never the dashboard caller).
   */
  async startScreenRecording(
    orgId: string,
    screenId: string,
    durationSeconds: number,
    requestedByUserId: string,
    ownership?: ScreenOwnershipScope,
  ): Promise<PreviewRecordingDto> {
    const screen = await this.findOne(orgId, screenId, ownership);

    const durationSec = Math.min(
      SCREEN_RECORDING_MAX_DURATION_SEC,
      Math.max(SCREEN_RECORDING_MIN_DURATION_SEC, Math.trunc(durationSeconds)),
    );

    await this.assertStorageQuotaAvailable(orgId);

    const startedAt = new Date().toISOString();
    const name = 'Screen capture — ' + screen.name;
    const pending = await this.previewRecordings.createScreenCapturePending(
      orgId,
      requestedByUserId,
      { name, targetScreenIds: [screenId], startedAt },
      screenId,
    );

    const recorderToken = this.recorderTokens.mint(screenId, orgId);
    const playerUrl = this.buildRecorderPlayerUrl(screen.slug, recorderToken);

    const jobData: ScreenRecordingJobData = {
      recordingId: pending.id,
      orgId,
      screenId,
      durationMs: durationSec * 1000,
      recorderToken,
      playerUrl,
      width: screen.resolutionW,
      height: screen.resolutionH,
    };
    await this.screenRecordingQueue.add(SCREEN_RECORDING_JOB_NAME, jobData);

    this.logger.log(
      'Enqueued screen recording ' +
        pending.id +
        ' for screen ' +
        screenId +
        ' in org ' +
        orgId +
        ' (' +
        durationSec +
        's) requested by ' +
        requestedByUserId,
    );

    // Re-read so the caller gets the full row DTO (status=pending, source,
    // screenId, retention) without re-exposing the presigned upload URL.
    return this.previewRecordings.findById(orgId, pending.id);
  }

  /**
   * Refuse a new screen recording when the org is already at/over its storage
   * quota. Mirrors `LimitsGuard`'s storage-kind math: `maxStorage` is in MB,
   * an unlimited cap short-circuits, and the usage is the same true footprint
   * (media + structural + recording bytes) so the two gates agree.
   */
  private async assertStorageQuotaAvailable(orgId: string): Promise<void> {
    const org = await this.organizations.findById(orgId);
    const limits = effectiveLimitsFor(org, this.softwareRights);
    const MB = 1024 * 1024;
    if (limits.maxStorage >= Number.MAX_SAFE_INTEGER / MB) {
      return;
    }
    const limitBytes = limits.maxStorage * MB;
    const usedBytes = await this.storageUsage.usedBytes(orgId);
    if (usedBytes >= limitBytes) {
      this.logger.warn(
        'Screen recording refused for org ' +
          orgId +
          ' — storage quota exhausted (' +
          usedBytes +
          '/' +
          limitBytes +
          ' bytes)',
      );
      throw new ForbiddenException(
        'Storage quota exhausted — free up space or upgrade your plan before recording a screen',
      );
    }
  }

  /**
   * Build the kiosk URL the headless recorder navigates to: the player origin
   * plus the screen slug path segment plus the recorder grant as a query
   * param. Mirrors the production kiosk URL shape `<PLAYER_URL>/<slug>` (the
   * last path segment is the screen slug, echoed back as X-Screen-Slug).
   */
  private buildRecorderPlayerUrl(slug: string, recorderToken: string): string {
    const base = this.config.get('PLAYER_URL', { infer: true }).replace(/\/+$/, '');
    const url = new URL(base + '/' + encodeURIComponent(slug));
    url.searchParams.set('recorderToken', recorderToken);
    return url.toString();
  }

  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof HttpException) return error;
    if (error instanceof QueryFailedError) {
      const msg = error.message.toLowerCase();
      if (msg.includes('duplicate') || msg.includes('unique')) {
        return new ConflictException('Screen already exists with a conflicting unique field');
      }
      if (msg.includes('foreign key') || msg.includes('violates foreign key')) {
        return new ConflictException(
          'Referenced entity does not exist (likely the target screen-group)',
        );
      }
    }
    this.logger.error(
      'ScreensService.' + op + ' failed',
      new Error('Sanitized screen persistence failure').stack,
    );
    return new InternalServerErrorException('Failed to ' + op + ' screen');
  }
}
