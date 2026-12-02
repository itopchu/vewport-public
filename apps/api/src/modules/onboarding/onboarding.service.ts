import { createHash, randomUUID } from 'node:crypto';
import {
  forwardRef,
  Inject,
  Injectable,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { ScreensGateway } from '../screens/gateways/screens.gateway';
import {
  CompositionStatus,
  DesignStatus,
  MediaAssetStatus,
  MediaType,
  ScreenOrientation,
  ScreenStatus,
  TransitionType,
  WIDGET_DESCRIPTORS,
  WIDGET_KINDS,
  type AdoptedSampleSummary,
  type ClearSamplesResult,
  type ClearWorkspaceResult,
  type ClearWorkspaceSummary,
  type CompleteOnboardingResult,
  type FeatureUsage,
  type OnboardingProfile,
  type OnboardingState,
  type Placement,
  type PlaylistDefaults,
  type SeededSampleSummary,
  type WidgetShowcaseResult,
} from '@vewport/shared-types';
import { Organization } from '../organizations/entities/organization.entity';
import { Design } from '../designs/entities/design.entity';
import { Composition } from '../compositions/entities/composition.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import { PlaylistItem } from '../playlists/entities/playlist-item.entity';
import { Screen } from '../screens/entities/screen.entity';
import { SiteEntity } from '../sites/entities/site.entity';
import { Schedule } from '../schedules/entities/schedule.entity';
import { ScreenGroup } from '../screen-groups/entities/screen-group.entity';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { MediaContent } from '../media/entities/media-content.entity';
import { queuePendingUploadCleanup } from '../media/queue-pending-upload-cleanup';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { MEDIA_STORAGE } from '../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../workers/storage/media-storage.interface';
import { MEDIA_QUEUE, type MediaJobData } from '../../workers/media.constants';
import { CompleteOnboardingDto } from './dto/complete-onboarding.dto';
import {
  SAMPLE_MEDIA_ASSETS,
  sampleAssetBuffer,
} from './sample-media.assets';
import {
  buildSampleCanvas,
  buildWidgetShowcaseCanvas,
  resolveSampleBlueprint,
  WIDGET_SHOWCASE_ITEM_SECONDS,
  WIDGET_SHOWCASE_PLAYLIST_NAME,
  WIDGET_SHOWCASE_TAG,
  type SeededMediaMap,
  type SeededMediaRef,
  type ShowcaseMediaKey,
} from './sample-content.catalog';

const SAMPLE_SCREEN_W = 1920;
const SAMPLE_SCREEN_H = 1080;

/**
 * TTL for the presigned GET URL embedded as the `src` of each sample design's
 * background image. The raw bucket object is not public (a direct GET 403s), so
 * the canvas must carry a signed URL. We use the S3/MinIO maximum (7 days) so
 * the dashboard design-list preview + designer render correctly out of the box;
 * the designer's MediaUrlCache and the player config both re-sign by
 * `data.mediaId` well before this lapses. The canonical (unsigned) URL is still
 * stored on the MediaAsset row — the media API re-signs it on read like any
 * other asset.
 */
const SAMPLE_IMAGE_URL_TTL_SECONDS = 7 * 24 * 60 * 60; // 604800 — S3 presign max

/**
 * First-run onboarding: records the welcome answers on the org and, on request,
 * seeds a tailored, plan-capped "starter workspace" of `isSample` content so a
 * newcomer sees the Media→Design→Composition→Playlist→Screen pipeline already
 * wired up and editable. Sample content is excluded from plan limits + storage
 * (see LimitsGuard / StorageUsageService) and is removable in one call.
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    // Registered for the feature-usage probes only (existence checks that gate
    // the contextual tips) — onboarding does not seed schedules or groups.
    @InjectRepository(Schedule)
    private readonly scheduleRepo: Repository<Schedule>,
    @InjectRepository(ScreenGroup)
    private readonly screenGroupRepo: Repository<ScreenGroup>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    // Used by clearWorkspace to kick any live player device off a screen it just
    // deleted, so the device unpairs cleanly instead of 401-looping on a token
    // whose screen no longer exists. forwardRef: the gateway's module graph and
    // onboarding both reach auth/org services.
    @Inject(forwardRef(() => ScreensGateway))
    private readonly screensGateway: ScreensGateway,
    private readonly dataSource: DataSource,
    // Low-res preview program: seeded sample media runs through the SAME
    // media worker pipeline as an upload (thumbnail + optimized variants),
    // instead of stamping `thumbnailUrl = url` (which defeated every preview
    // tier — 640w thumbnail AND webp/avif variants — for 62% of dev rows).
    // Appended LAST so hand-rolled positional-arg specs keep their
    // construction order (same convention as MediaProcessor).
    @InjectQueue(MEDIA_QUEUE)
    private readonly mediaQueue: Queue<MediaJobData>,
  ) {}

  /** Current onboarding state for an org (drives the welcome dialog + banner). */
  async getState(orgId: string): Promise<OnboardingState> {
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    return this.buildState(this.orgRepo.manager, org);
  }

  /**
   * Which optional features this org has ACTUALLY used.
   *
   * Backs the contextual tips: a tip is only worth showing while the tool it
   * teaches is still unused, so each flag here gates one tip. Every probe is a
   * `count`-free `EXISTS`-style existence check scoped to `orgId` (Rule 6) —
   * we never pull rows, and the probes run concurrently.
   *
   * `animations` in particular has to live server-side: the designs list
   * endpoint deliberately omits `animationData` (it is heavy jsonb), so the
   * web app cannot answer this without refetching every design in full.
   */
  async getFeatureUsage(orgId: string): Promise<FeatureUsage> {
    const [schedules, screenGroups, animations, videoWalls] = await Promise.all([
      this.scheduleRepo.exist({ where: { organizationId: orgId } }),
      this.screenGroupRepo.exist({ where: { organizationId: orgId } }),
      this.designRepo.exist({
        where: { organizationId: orgId, animationData: Not(IsNull()) },
      }),
      this.videoWallRepo.exist({ where: { organizationId: orgId } }),
    ]);
    return { schedules, screenGroups, animations, videoWalls };
  }

  /**
   * Record the welcome answers and, when `seedSamples`, seed the tailored
   * starter workspace. Idempotent: re-calling never double-stamps completion
   * and never re-seeds (a second call with samples already seeded is a no-op
   * on the content). The whole operation is one transaction.
   */
  async complete(
    orgId: string,
    userId: string,
    dto: CompleteOnboardingDto,
  ): Promise<CompleteOnboardingResult> {
    const profile: OnboardingProfile = {
      useCase: dto.profile.useCase,
      goal: dto.profile.goal,
      ...(dto.profile.goals && dto.profile.goals.length > 0
        ? { goals: dto.profile.goals }
        : {}),
      screenScale: dto.profile.screenScale,
      ...(dto.profile.contentSource !== undefined
        ? { contentSource: dto.profile.contentSource }
        : {}),
    };

    // Collected inside the seed, enqueued only AFTER the transaction commits —
    // enqueueing mid-transaction would race the worker against the uncommitted
    // media rows (the processor drops a job whose row it cannot find).
    const pendingMediaJobs: MediaJobData[] = [];
    try {
      const result = await this.dataSource.transaction(async (manager) => {
        const orgRepo = manager.getRepository(Organization);
        const org = await orgRepo.findOne({ where: { id: orgId } });
        if (!org) {
          throw new NotFoundException('Organization ' + orgId + ' not found');
        }

        let seeded: SeededSampleSummary | null = null;
        if (dto.seedSamples && org.sampleContentSeededAt === null) {
          seeded = await this.seedWithin(
            manager,
            org,
            userId,
            profile,
            pendingMediaJobs,
          );
          org.sampleContentSeededAt = new Date();
          this.logger.log(
            'Seeded tailored sample workspace for org ' +
              orgId +
              ' (' +
              seeded.media +
              ' media, ' +
              seeded.designs +
              ' designs, ' +
              seeded.compositions +
              ' compositions, ' +
              seeded.playlists +
              ' playlist, ' +
              seeded.screens +
              ' screens, ' +
              seeded.videoWalls +
              ' video wall; use-case=' +
              profile.useCase +
              ')',
          );
        }

        if (org.onboardingCompletedAt === null) {
          org.onboardingCompletedAt = new Date();
        }
        org.onboardingProfile = profile;
        await orgRepo.save(org);

        const state = await this.buildState(manager, org);
        return { state, seeded };
      });
      // Post-commit: run the seeded sample media through the normal worker
      // pipeline (thumbnail + optimized variants). Best-effort — a dead Redis
      // never fails onboarding; the backfill script covers missed rows.
      await this.enqueueSeededMediaJobs(orgId, pendingMediaJobs);
      return result;
    } catch (error: unknown) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to complete onboarding for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to complete onboarding');
    }
  }

  /**
   * Enqueue the standard media `process` job for every sample asset the seed
   * just committed — the exact queue name + payload shape MediaService uses,
   * so the existing media worker authors the 640w thumbnail, the webp/avif
   * variant ladder, and (for the sample video) the HLS ladder, stamping BOTH
   * `media_contents` and every linked `media_assets` row via `writeDerived`.
   * Per-job failures are logged and swallowed: the sample rows stay READY and
   * fully usable (just previewless until `backfill-media-variants` re-covers
   * them); a Redis blip must never fail the onboarding request itself.
   */
  private async enqueueSeededMediaJobs(
    orgId: string,
    jobs: ReadonlyArray<MediaJobData>,
  ): Promise<void> {
    for (const job of jobs) {
      try {
        await this.mediaQueue.add('process', job, {
          // Stable, colon-free jobId (BullMQ rejects ':') so an onboarding
          // retry de-dupes against a job that is still queued.
          jobId: 'onboarding-media-' + job.mediaId,
        });
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to enqueue media-process job for seeded sample ' +
            job.mediaId + ' (org ' + orgId + '): ' + err.message,
        );
      }
    }
    if (jobs.length > 0) {
      this.logger.log(
        'Enqueued ' + String(jobs.length) +
          ' media-process job(s) for seeded sample media in org ' + orgId,
      );
    }
  }

  /** Finish onboarding without seeding anything (owner chose to skip). */
  async skip(orgId: string): Promise<OnboardingState> {
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    if (org.onboardingCompletedAt === null) {
      org.onboardingCompletedAt = new Date();
      try {
        await this.orgRepo.save(org);
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(
          'Failed to skip onboarding for org ' + orgId + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException('Failed to skip onboarding');
      }
      this.logger.log('Onboarding skipped for org ' + orgId);
    }
    return this.buildState(this.orgRepo.manager, org);
  }

  /**
   * Seed (or IDEMPOTENTLY re-create) the universal ALL-WIDGETS showcase for the
   * current org: one 1920×1080 `isSample` Design per {@link WIDGET_KINDS} entry
   * (each placing a single centered widget host rect, config from the descriptor
   * default), each wrapped in an auto-Composition, all looped on ONE `isSample`
   * Playlist named {@link WIDGET_SHOWCASE_PLAYLIST_NAME}. UNLIKE the first-run
   * seed this is on-demand and OWNER-reachable at any time — `complete()` is
   * once-per-org, so an already-onboarded owner (including our own) could never
   * receive it otherwise.
   *
   * IDEMPOTENT: a prior showcase (its playlist + the designs/compositions it
   * loops) is removed first — FK-safely and adopt-aware — so a second call
   * REPLACES rather than duplicates. The playlist is seeded UNBOUND (it is never
   * set as a screen's `currentPlaylistId`), so it never displaces a screen's
   * real/vertical loop; `isSample: true` lets "Clear samples" adopt-on-reference
   * handle it like any other seeded content. The whole operation is one
   * transaction.
   */
  async seedWidgetShowcase(
    orgId: string,
    userId: string,
  ): Promise<WidgetShowcaseResult> {
    let out: { seeded: SeededSampleSummary; playlistId: string };
    try {
      out = await this.dataSource.transaction(async (manager) => {
        // Serialize concurrent showcase seeds for THIS org: without it two
        // simultaneous OWNER calls could each pass removePriorWidgetShowcase
        // under READ COMMITTED and both insert (30 designs). A per-org
        // transaction-scoped advisory lock makes the second call wait, then see
        // + replace the first's rows. Released automatically at commit/rollback.
        await manager.query(
          'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
          ['vewport:widget-showcase', orgId],
        );
        const org = await manager
          .getRepository(Organization)
          .findOne({ where: { id: orgId } });
        if (!org) {
          throw new NotFoundException('Organization ' + orgId + ' not found');
        }
        await this.removePriorWidgetShowcase(manager, orgId);
        return this.seedWidgetShowcaseWithin(manager, orgId, userId);
      });
    } catch (error: unknown) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to seed the widget showcase for org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to seed the widget showcase');
    }

    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    this.logger.log(
      'Seeded widget showcase for org ' +
        orgId +
        ' (' +
        out.seeded.designs +
        ' designs, ' +
        out.seeded.compositions +
        ' compositions, 1 playlist ' +
        out.playlistId +
        ')',
    );
    return {
      state: await this.buildState(this.orgRepo.manager, org),
      seeded: out.seeded,
      playlistId: out.playlistId,
    };
  }

  /**
   * Remove the org's first-run sample content, FK-safe, with ADOPT-ON-REFERENCE.
   *
   * The naive "delete everything `isSample`" approach 500s because the banner
   * invites owners to "Edit them freely" and sample content is NOT excluded
   * from the composition/design pickers — so a sample record can end up woven
   * into the owner's REAL content, where two foreign keys make a blind delete
   * either fail or corrupt real data:
   *
   *  - `playlist_items.composition_id` is ON DELETE RESTRICT, so deleting a
   *    sample Composition that a REAL playlist item references is rejected by
   *    Postgres → QueryFailedError → 500.
   *  - `composition_design_refs.design_id` is ON DELETE CASCADE, so deleting a
   *    sample Design referenced by a REAL composition would silently strip it
   *    from that composition's reverse-dependency index.
   *  - Sample MEDIA assets carry NO DB FK (a composition references media only
   *    by id inside the placements JSONB + audioTrack). The same adopt-on-
   *    reference rule applies: a sample media asset whose id appears in a REAL
   *    composition is promoted to real; the rest are deleted (and their bucket
   *    object best-effort removed). Video walls have no inbound reference, so
   *    they are always deleted.
   *
   * The product rule: sample content the user has adopted into their real work
   * is PRESERVED — promoted to real (`isSample = false`) — never destroyed.
   * Everything else is deleted. The whole operation is one transaction; FK
   * ordering is screens → video walls → playlist_items → playlists →
   * compositions → designs → media.
   */
  async clearSamples(orgId: string): Promise<ClearSamplesResult> {
    let result: { removed: SeededSampleSummary; adopted: AdoptedSampleSummary };
    try {
      result = await this.dataSource.transaction(async (manager) => {
        const designRepo = manager.getRepository(Design);
        const compRepo = manager.getRepository(Composition);
        const playlistRepo = manager.getRepository(Playlist);
        const itemRepo = manager.getRepository(PlaylistItem);
        const screenRepo = manager.getRepository(Screen);
        const mediaRepo = manager.getRepository(MediaAsset);
        const videoWallRepo = manager.getRepository(VideoWall);

        // (a) Sample SCREENS first. `screens.current_playlist_id` is ON DELETE
        // SET NULL, so this also detaches them from any sample playlist about
        // to be removed without taking the playlist with it.
        const screensRes = await screenRepo.delete({
          organizationId: orgId,
          isSample: true,
        });
        this.logger.log(
          'Cleared ' +
            String(screensRes.affected ?? 0) +
            ' sample screens for org ' +
            orgId,
        );

        // (a.i) Sample VIDEO WALLS. Nothing references a wall (its zones point
        // OUT at playlists by id; no FK points IN), so these are always deleted.
        // Done before the sample playlists go so the spatial model stays valid
        // mid-transaction, though ordering is not strictly required here.
        const videoWallsRes = await videoWallRepo.delete({
          organizationId: orgId,
          isSample: true,
        });
        this.logger.log(
          'Cleared ' +
            String(videoWallsRes.affected ?? 0) +
            ' sample video walls for org ' +
            orgId,
        );

        // (b) The sample compositions, and which of them a REAL (non-sample)
        // playlist item references — those must be ADOPTED, never deleted
        // (the RESTRICT FK would reject the delete).
        const sampleComps = await compRepo.find({
          where: { organizationId: orgId, isSample: true },
          select: { id: true },
        });
        const sampleCompIds = sampleComps.map((c) => c.id);

        const adoptedCompIds = await this.findCompositionsReferencedByRealPlaylist(
          manager,
          orgId,
          sampleCompIds,
        );

        let adoptedCompositions = 0;
        if (adoptedCompIds.length > 0) {
          const adoptCompRes = await compRepo.update(
            { organizationId: orgId, id: In(adoptedCompIds) },
            { isSample: false },
          );
          adoptedCompositions = adoptCompRes.affected ?? adoptedCompIds.length;
          this.logger.log(
            'Adopted ' +
              String(adoptedCompositions) +
              ' sample compositions referenced by real playlists for org ' +
              orgId,
          );
        }

        // The compositions we will actually delete: sample comps minus the
        // adopted ones.
        const adoptedCompIdSet = new Set(adoptedCompIds);
        const deletableCompIds = sampleCompIds.filter(
          (id) => !adoptedCompIdSet.has(id),
        );

        // (b.i) Adopt the sample DESIGNS that adopted compositions reference,
        // so the CASCADE on `composition_design_refs.design_id` cannot strip an
        // adopted (now real) composition's design when we delete sample designs.
        const designIdsToAdopt = new Set<string>();
        if (adoptedCompIds.length > 0) {
          const refDesignIds = await this.findReferencedDesignIds(
            manager,
            adoptedCompIds,
          );
          for (const id of refDesignIds) designIdsToAdopt.add(id);
        }

        // (c) Adopt any sample DESIGN referenced by a NON-sample composition,
        // so deleting sample designs can't corrupt a real composition.
        const designsInRealComps =
          await this.findSampleDesignsReferencedByRealComposition(
            manager,
            orgId,
          );
        for (const id of designsInRealComps) designIdsToAdopt.add(id);

        let adoptedDesigns = 0;
        if (designIdsToAdopt.size > 0) {
          const adoptDesignRes = await designRepo.update(
            {
              organizationId: orgId,
              isSample: true,
              id: In([...designIdsToAdopt]),
            },
            { isSample: false },
          );
          adoptedDesigns = adoptDesignRes.affected ?? 0;
          this.logger.log(
            'Adopted ' +
              String(adoptedDesigns) +
              ' sample designs referenced by real content for org ' +
              orgId,
          );
        }

        // (d) Delete playlist_items defensively by predicate: every item in a
        // sample playlist, plus any item still pointing at a to-be-deleted
        // (non-adopted) composition. After adoption the latter only live in
        // sample playlists, but the explicit predicate guarantees no RESTRICT
        // FK can block the composition delete below. Guard empty arrays so we
        // never emit `IN ()`.
        const samplePlaylists = await playlistRepo.find({
          where: { organizationId: orgId, isSample: true },
          select: { id: true },
        });
        const samplePlaylistIds = samplePlaylists.map((p) => p.id);

        if (samplePlaylistIds.length > 0 && deletableCompIds.length > 0) {
          await itemRepo
            .createQueryBuilder()
            .delete()
            .where('playlist_id IN (:...playlistIds)', {
              playlistIds: samplePlaylistIds,
            })
            .orWhere('composition_id IN (:...compIds)', {
              compIds: deletableCompIds,
            })
            .execute();
        } else if (samplePlaylistIds.length > 0) {
          await itemRepo.delete({ playlistId: In(samplePlaylistIds) });
        } else if (deletableCompIds.length > 0) {
          await itemRepo.delete({ compositionId: In(deletableCompIds) });
        }

        // (e) Sample playlists.
        const playlistsRes = await playlistRepo.delete({
          organizationId: orgId,
          isSample: true,
        });

        // (f) Sample compositions — only the non-adopted remain flagged sample,
        // and (d) cleared every playlist_item that referenced them, so the
        // RESTRICT FK is satisfied.
        const compsRes = await compRepo.delete({
          organizationId: orgId,
          isSample: true,
        });

        // (g) Sample designs — only the non-adopted remain flagged sample. Any
        // design adopted in (b.i)/(c) is now real and is left untouched.
        const designsRes = await designRepo.delete({
          organizationId: orgId,
          isSample: true,
        });

        // (h) Sample MEDIA — last (no row FK points at it; references live only
        // in the placements/audioTrack JSONB). Adopt any sample asset whose id
        // is referenced by a NON-sample composition (so a real composition never
        // dangles); delete the rest and best-effort remove their bucket objects.
        const sampleMedia = await mediaRepo.find({
          where: { organizationId: orgId, isSample: true },
          select: { id: true, storageKey: true },
        });

        const referencedMediaIds =
          await this.findMediaReferencedByRealComposition(manager, orgId);
        const sampleMediaIdSet = new Set(sampleMedia.map((m) => m.id));
        const adoptMediaIds = [...referencedMediaIds].filter((id) =>
          sampleMediaIdSet.has(id),
        );

        let adoptedMedia = 0;
        if (adoptMediaIds.length > 0) {
          const adoptMediaRes = await mediaRepo.update(
            { organizationId: orgId, isSample: true, id: In(adoptMediaIds) },
            { isSample: false },
          );
          adoptedMedia = adoptMediaRes.affected ?? 0;
          this.logger.log(
            'Adopted ' +
              String(adoptedMedia) +
              ' sample media assets referenced by real content for org ' +
              orgId,
          );
        }

        const adoptMediaIdSet = new Set(adoptMediaIds);
        const deletableMedia = sampleMedia.filter(
          (m) => !adoptMediaIdSet.has(m.id),
        );

        let mediaRemoved = 0;
        if (deletableMedia.length > 0) {
          const delMediaRes = await mediaRepo.delete({
            organizationId: orgId,
            isSample: true,
            id: In(deletableMedia.map((m) => m.id)),
          });
          mediaRemoved = delMediaRes.affected ?? 0;
          // Best-effort bucket cleanup (mirrors MediaService). EMBED assets have
          // a null storageKey — nothing to delete. Fire-and-forget so a storage
          // hiccup never fails the (already-committed-intent) DB clear.
          for (const asset of deletableMedia) {
            if (asset.storageKey) {
              const key = asset.storageKey;
              this.storage.deleteObject(key).catch((cleanupErr: unknown) => {
                const e =
                  cleanupErr instanceof Error
                    ? cleanupErr
                    : new Error(String(cleanupErr));
                this.logger.warn(
                  'Orphan sample-media object cleanup failed for ' +
                    key +
                    ': ' +
                    e.message,
                );
              });
            }
          }
        }

        return {
          removed: {
            media: mediaRemoved,
            designs: designsRes.affected ?? 0,
            compositions: compsRes.affected ?? 0,
            playlists: playlistsRes.affected ?? 0,
            screens: screensRes.affected ?? 0,
            videoWalls: videoWallsRes.affected ?? 0,
          },
          adopted: {
            media: adoptedMedia,
            designs: adoptedDesigns,
            compositions: adoptedCompositions,
          },
        };
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to clear sample content for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to clear sample content');
    }

    const { removed, adopted } = result;
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    this.logger.log(
      'Cleared sample content for org ' +
        orgId +
        ' (' +
        removed.media +
        ' media, ' +
        removed.designs +
        ' designs, ' +
        removed.compositions +
        ' compositions, ' +
        removed.playlists +
        ' playlists, ' +
        removed.screens +
        ' screens, ' +
        removed.videoWalls +
        ' video walls; adopted ' +
        adopted.media +
        ' media + ' +
        adopted.designs +
        ' designs + ' +
        adopted.compositions +
        ' compositions into real content)',
    );
    return {
      state: await this.buildState(this.orgRepo.manager, org),
      removed,
      adopted,
    };
  }

  /**
   * Clear the WHOLE workspace — delete every CONTENT record the org has made
   * (real + sample alike) and return the org to the fresh-newcomer state: the
   * welcome questionnaire + sample offer re-arm. This is the OWNER-only "reset
   * my workspace" / test-cleanup action, distinct from {@link clearSamples}
   * (which only removes seeded `isSample` rows, with adopt-on-reference).
   *
   * Scope — CONTENT ONLY. Deleted: media, designs, compositions, playlists,
   * screens, video walls, schedules, screen groups, org-authored design
   * templates, and live-preview recordings (plus their children, which CASCADE).
   * KEPT: the org row, memberships, plan/billing, API keys, webhooks, SSO,
   * pending invitations, alert/notification rules, and growth/referral history.
   *
   * Because we delete EVERYTHING (no adopt-on-reference needed) the FK graph is
   * satisfied by a single dependency-ordered sweep. The only intra-content
   * RESTRICT edge is `playlist_items.composition_id`, so playlists (which CASCADE
   * their items) are deleted before compositions. Screen children (heartbeats,
   * diagnostics, play events), playlist items, composition design/media refs,
   * design versions, screen-group members, recording share tokens and stream
   * connections all CASCADE from their parents. The tables whose entities are
   * not registered in this module are deleted via a table-name DELETE query
   * builder (tenant-scoped, with a reliable affected-row count).
   *
   * The DB work is one transaction; the media bucket objects are swept
   * best-effort AFTER commit, except unresolved pending uploads, whose raw key
   * and signed-byte hold stay in the durable cleanup journal until their writer
   * can be safely retired (object storage has no transactional rollback, and
   * a storage hiccup must never fail an already-committed content reset).
   */
  async clearWorkspace(orgId: string): Promise<ClearWorkspaceResult> {
    let removed: ClearWorkspaceSummary;
    let mediaKeys: string[];
    let kickIds: string[];
    try {
      const out = await this.dataSource.transaction(async (manager) => {
        const orgRepo = manager.getRepository(Organization);
        const org = await orgRepo.findOne({ where: { id: orgId }, lock: { mode: 'pessimistic_write' } });
        if (!org) {
          throw new NotFoundException('Organization ' + orgId + ' not found');
        }

        // Same Org -> entry fence as upload preparation/finalization/removal.
        // Journal unresolved write authority before the bulk deletion can erase it.
        await queuePendingUploadCleanup(manager, orgId);

        // Collect ordinary media storage keys for the post-commit bucket sweep.
        // EMBED assets carry a null storageKey (nothing to delete).
        const media = await manager.getRepository(MediaAsset).find({
          where: { organizationId: orgId },
          select: { id: true, storageKey: true, status: true, contentId: true },
        });
        const keys = media
          .filter((m) => !(m.status === MediaAssetStatus.PENDING_UPLOAD && m.contentId === null))
          .map((m) => m.storageKey)
          .filter((k): k is string => typeof k === 'string' && k.length > 0);

        // Helper: tenant-scoped DELETE on a table not registered in this module.
        const deleteFrom = async (table: string): Promise<number> => {
          const res = await manager
            .createQueryBuilder()
            .delete()
            .from(table)
            .where('organization_id = :orgId', { orgId })
            .execute();
          return res.affected ?? 0;
        };

        // (1) Leaf analytics/diagnostic rows. These also CASCADE from screens,
        // but clearing them first keeps the sweep independent of FK direction.
        await deleteFrom('play_events');
        const recordings = await deleteFrom('live_preview_recordings');

        // (2) Schedules + screen groups (members CASCADE from the group).
        const schedules = await deleteFrom('schedules');
        const screenGroups = await deleteFrom('screen_groups');

        // (3) Screens (heartbeats + diagnostics CASCADE). Done before playlists;
        // `screens.current_playlist_id` is ON DELETE SET NULL so the order is
        // not strictly required, but mirrors clearSamples for consistency.
        // First collect the PAIRED screens (those a live device may be holding a
        // token for) so we can kick them off after commit — otherwise the device
        // keeps a token whose screen no longer exists and 401-loops.
        const pairedScreens = await manager.getRepository(Screen).find({
          where: { organizationId: orgId },
          select: { id: true, tokenHash: true },
        });
        const kickScreenIds = pairedScreens
          .filter((s) => s.tokenHash !== null)
          .map((s) => s.id);
        const screensRes = await manager
          .getRepository(Screen)
          .delete({ organizationId: orgId });

        // (4) Video walls — nothing references a wall (zones point OUT by id).
        const videoWallsRes = await manager
          .getRepository(VideoWall)
          .delete({ organizationId: orgId });

        // (5) Playlists (playlist_items CASCADE) BEFORE compositions, so the
        // RESTRICT FK on playlist_items.composition_id is already satisfied.
        const playlistsRes = await manager
          .getRepository(Playlist)
          .delete({ organizationId: orgId });

        // (6) Compositions (composition_design/media_refs CASCADE) then designs
        // (design_versions CASCADE).
        const compsRes = await manager
          .getRepository(Composition)
          .delete({ organizationId: orgId });
        const designsRes = await manager
          .getRepository(Design)
          .delete({ organizationId: orgId });

        // (7) Stream connections (also CASCADE from media, deleted explicitly
        // first for clarity) then the media assets themselves.
        await deleteFrom('stream_connections');
        const mediaRes = await manager
          .getRepository(MediaAsset)
          .delete({ organizationId: orgId });

        // (8) Org-authored design templates only. System templates carry a NULL
        // organization_id, so this predicate never touches the shared catalog.
        const templates = await deleteFrom('design_templates');

        // (9) Re-arm onboarding: back to fresh-newcomer so the welcome dialog +
        // sample offer reappear on next load.
        org.onboardingCompletedAt = null;
        org.onboardingProfile = null;
        org.sampleContentSeededAt = null;
        await orgRepo.save(org);

        const summary: ClearWorkspaceSummary = {
          media: mediaRes.affected ?? 0,
          designs: designsRes.affected ?? 0,
          compositions: compsRes.affected ?? 0,
          playlists: playlistsRes.affected ?? 0,
          screens: screensRes.affected ?? 0,
          videoWalls: videoWallsRes.affected ?? 0,
          schedules,
          screenGroups,
          templates,
          recordings,
        };
        return { summary, keys, kickScreenIds };
      });
      removed = out.summary;
      mediaKeys = out.keys;
      kickIds = out.kickScreenIds;
    } catch (error: unknown) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error(
        'Failed to commit workspace content reset',
        new Error('Workspace content reset transaction failed').stack,
      );
      throw new InternalServerErrorException('Failed to clear workspace');
    }

    // Best-effort bucket cleanup (mirrors clearSamples / MediaService). Fire-
    // and-forget so a storage hiccup never fails the committed content reset.
    for (const key of mediaKeys) {
      this.storage.deleteObject(key).catch((cleanupErr: unknown) => {
        const e =
          cleanupErr instanceof Error
            ? cleanupErr
            : new Error(String(cleanupErr));
        this.logger.warn(
          'Orphan media object cleanup failed for ' + key + ': ' + e.message,
        );
      });
    }

    // Kick any live player device off a screen we just deleted (mirrors the
    // unlock/rotate/release flows). The device receives `pairing:revoked`, wipes
    // its local token and returns to the pairing screen — instead of polling a
    // now-deleted screen forever and 401-looping. Best-effort + post-commit: the
    // screens are already gone, so a failed kick must never undo the reset.
    for (const screenId of kickIds) {
      try {
        this.screensGateway.kickPlayerSocket(screenId, 'pairing_revoked');
      } catch (kickErr: unknown) {
        const e = kickErr instanceof Error ? kickErr : new Error(String(kickErr));
        this.logger.warn(
          'Failed to kick player socket for cleared screen ' +
            screenId +
            ': ' +
            e.message,
        );
      }
    }
    if (kickIds.length > 0) {
      this.logger.log(
        'Kicked ' +
          kickIds.length +
          ' live player device(s) off cleared screens for org ' +
          orgId,
      );
    }

    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    this.logger.warn(
      'Cleared workspace for org ' +
        orgId +
        ' (' +
        removed.media +
        ' media, ' +
        removed.designs +
        ' designs, ' +
        removed.compositions +
        ' compositions, ' +
        removed.playlists +
        ' playlists, ' +
        removed.screens +
        ' screens, ' +
        removed.videoWalls +
        ' video walls, ' +
        removed.schedules +
        ' schedules, ' +
        removed.screenGroups +
        ' groups, ' +
        removed.templates +
        ' templates, ' +
        removed.recordings +
        ' recordings; onboarding re-armed)',
    );
    return {
      state: await this.buildState(this.orgRepo.manager, org),
      removed,
    };
  }

  /**
   * Of the given sample composition ids, return those referenced by a
   * playlist_item belonging to a NON-sample (real) playlist in this org. Those
   * compositions must be adopted rather than deleted (the RESTRICT FK on
   * `playlist_items.composition_id` would otherwise reject the delete). Tenant-
   * scoped via the playlists.organization_id join. Empty input ⇒ empty result.
   */
  private async findCompositionsReferencedByRealPlaylist(
    manager: EntityManager,
    orgId: string,
    sampleCompIds: string[],
  ): Promise<string[]> {
    if (sampleCompIds.length === 0) {
      return [];
    }
    const placeholders = sampleCompIds
      .map((_, i) => '$' + String(i + 2))
      .join(', ');
    const rows = (await manager.query(
      `SELECT DISTINCT pi."composition_id" AS "compositionId"
         FROM "playlist_items" pi
         JOIN "playlists" p ON p."id" = pi."playlist_id"
        WHERE p."organization_id" = $1
          AND p."is_sample" = false
          AND pi."composition_id" IN (${placeholders})`,
      [orgId, ...sampleCompIds],
    )) as Array<{ compositionId: string }>;
    return rows.map((r) => r.compositionId);
  }

  /**
   * Design ids referenced (via the materialized `composition_design_refs`
   * index) by any of the given compositions. Used to adopt the designs that an
   * adopted composition depends on. Empty input ⇒ empty result.
   */
  private async findReferencedDesignIds(
    manager: EntityManager,
    compositionIds: string[],
  ): Promise<string[]> {
    if (compositionIds.length === 0) {
      return [];
    }
    const placeholders = compositionIds
      .map((_, i) => '$' + String(i + 1))
      .join(', ');
    const rows = (await manager.query(
      `SELECT DISTINCT "design_id" AS "designId"
         FROM "composition_design_refs"
        WHERE "composition_id" IN (${placeholders})`,
      compositionIds,
    )) as Array<{ designId: string }>;
    return rows.map((r) => r.designId);
  }

  /**
   * Sample design ids (in this org) that are referenced by a NON-sample
   * composition via `composition_design_refs`. Those designs must be adopted so
   * deleting sample designs can't CASCADE-strip a real composition's ref row.
   * Tenant-scoped on both the design and the referencing composition.
   */
  private async findSampleDesignsReferencedByRealComposition(
    manager: EntityManager,
    orgId: string,
  ): Promise<string[]> {
    const rows = (await manager.query(
      `SELECT DISTINCT d."id" AS "designId"
         FROM "composition_design_refs" cdr
         JOIN "designs" d ON d."id" = cdr."design_id"
         JOIN "compositions" c ON c."id" = cdr."composition_id"
        WHERE d."organization_id" = $1
          AND d."is_sample" = true
          AND c."organization_id" = $1
          AND c."is_sample" = false`,
      [orgId],
    )) as Array<{ designId: string }>;
    return rows.map((r) => r.designId);
  }

  /**
   * Media-asset ids referenced by any NON-sample composition in this org —
   * collected from the placements JSONB (kinds `media` / `embed` / `stream`,
   * each carrying a `mediaAssetId`) plus the composition's `audioTrack`. Mirrors
   * CompositionsService.extractContentRefs so the adoption rule for media is the
   * same the rest of the platform uses. Tenant-scoped on the composition's org.
   *
   * Reads the JSONB through the typed repository (not raw SQL) so the extraction
   * stays robust to the placement union shape rather than brittle `->>` probing.
   */
  private async findMediaReferencedByRealComposition(
    manager: EntityManager,
    orgId: string,
  ): Promise<Set<string>> {
    const realComps = await manager.getRepository(Composition).find({
      where: { organizationId: orgId, isSample: false },
      select: { id: true, placements: true, audioTrack: true },
    });
    const ids = new Set<string>();
    for (const comp of realComps) {
      for (const placement of comp.placements ?? []) {
        const content = placement.content;
        if (content.kind === 'media' || content.kind === 'stream') {
          ids.add(content.mediaAssetId);
        } else if (content.kind === 'embed' && content.mediaAssetId) {
          ids.add(content.mediaAssetId);
        }
      }
      if (comp.audioTrack?.mediaAssetId) {
        ids.add(comp.audioTrack.mediaAssetId);
      }
    }
    return ids;
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async buildState(
    manager: EntityManager,
    org: Organization,
  ): Promise<OnboardingState> {
    const sampleContentCount = await this.countSamples(manager, org.id);
    return {
      completed: org.onboardingCompletedAt !== null,
      completedAt: org.onboardingCompletedAt
        ? org.onboardingCompletedAt.toISOString()
        : null,
      profile: org.onboardingProfile ?? null,
      sampleContentSeededAt: org.sampleContentSeededAt
        ? org.sampleContentSeededAt.toISOString()
        : null,
      sampleContentCount,
    };
  }

  private async countSamples(
    manager: EntityManager,
    orgId: string,
  ): Promise<number> {
    const where = { organizationId: orgId, isSample: true } as const;
    const [m, d, c, p, s, v] = await Promise.all([
      manager.getRepository(MediaAsset).count({ where }),
      manager.getRepository(Design).count({ where }),
      manager.getRepository(Composition).count({ where }),
      manager.getRepository(Playlist).count({ where }),
      manager.getRepository(Screen).count({ where }),
      manager.getRepository(VideoWall).count({ where }),
    ]);
    return m + d + c + p + s + v;
  }

  /**
   * Persist the tailored, per-vertical sample workspace for a newcomer — driven
   * by their welcome answers (`profile.useCase`/`goal` + the org's plan) via
   * `resolveSampleBlueprint`, so a school, a clinic and a hotel each land in a
   * workspace that speaks THEIR world (per-vertical screen names, palette, copy,
   * and embedded LIVE widgets), not a demo of ours. Seeds a small starter MEDIA
   * library + a sample VIDEO loop, one DESIGN per blueprint entry (each an
   * accent-washed canvas with an optional live widget) auto-wrapped in a
   * COMPOSITION, plus the real-video composition, all looped on a per-vertical
   * PLAYLIST bound to the plan-capped sample SCREEN(s) and mirrored across a 2×1
   * VIDEO WALL. Every record is `isSample = true`.
   *
   * `profile` is passed in explicitly because `org.onboardingProfile` is only
   * assigned by the caller AFTER this seed runs (one transaction). Uploads hit
   * object storage (no transactional rollback), so a failed upload is logged +
   * skipped rather than aborting the seed; DB rows are all created inside the
   * caller's transaction via `manager`-resolved repos.
   */
  private async seedWithin(
    manager: EntityManager,
    org: Organization,
    userId: string,
    profile: OnboardingProfile,
    pendingMediaJobs: MediaJobData[],
  ): Promise<SeededSampleSummary> {
    const nowIso = new Date().toISOString();
    const blueprint = resolveSampleBlueprint(
      profile.useCase,
      profile.goals?.length ? profile.goals : [profile.goal],
      org.plan,
    );

    const designRepo = manager.getRepository(Design);
    const compRepo = manager.getRepository(Composition);
    const playlistRepo = manager.getRepository(Playlist);
    const itemRepo = manager.getRepository(PlaylistItem);
    const screenRepo = manager.getRepository(Screen);
    const mediaRepo = manager.getRepository(MediaAsset);
    const videoWallRepo = manager.getRepository(VideoWall);

    // ── (1) Starter media library: a few neutral sample IMAGES so the owner
    //     sees the Media→Design pipeline populated and has assets to drop in.
    //     (Per-vertical curated photography is a follow-up; these are badged
    //     "Sample" and removable.) The seeded designs themselves use a
    //     per-vertical accent wash + live widget, so they render with zero
    //     media dependency even if an upload fails.
    const media = await this.seedMediaLibrary(
      mediaRepo,
      org.id,
      userId,
      pendingMediaJobs,
    );
    let mediaCount = Object.keys(media).length;

    // ── (2) The bundled sample VIDEO loop, uploaded as a real VIDEO asset ────
    const videoRef = await this.seedSampleVideo(
      mediaRepo,
      org.id,
      userId,
      pendingMediaJobs,
    );
    if (videoRef) {
      mediaCount += 1;
    }

    // ── (3) One tailored DESIGN per blueprint entry, each wrapped in an
    //     auto-composition. Per-vertical copy + accent + an optional embedded
    //     LIVE widget (clock/countdown/table/weather/calendar) make the seed
    //     feel alive on first pair.
    const compositions: Composition[] = [];
    for (const spec of blueprint.designs) {
      const design = await designRepo.save(
        designRepo.create({
          organizationId: org.id,
          name: spec.name,
          description: null,
          tags: ['sample'],
          width: spec.width,
          height: spec.height,
          status: DesignStatus.PUBLISHED,
          thumbnailUrl: null,
          currentVersion: 1,
          canvasData: buildSampleCanvas(
            spec.width,
            spec.height,
            blueprint.background,
            spec.headline,
            spec.sub,
            blueprint.accent,
            nowIso,
            spec.widget,
          ),
          animationData: null,
          isSample: true,
          createdById: userId,
          lastEditedById: userId,
        }),
      );

      const composition = await compRepo.save(
        compRepo.create({
          organizationId: org.id,
          name: spec.name,
          description: null,
          canvasW: spec.width,
          canvasH: spec.height,
          backgroundColor: null,
          placements: [
            {
              id: randomUUID().replace(/-/g, ''),
              transform: {
                x: 0,
                y: 0,
                w: spec.width,
                h: spec.height,
                zIndex: 0,
              },
              content: { kind: 'design', designId: design.id },
              fitMode: 'contain',
              opacity: 1,
            },
          ],
          audioTrack: null,
          thumbnailUrl: null,
          status: CompositionStatus.PUBLISHED,
          currentVersion: 1,
          isAuto: true,
          isSample: true,
          createdById: userId,
          lastEditedById: userId,
        }),
      );
      compositions.push(composition);
    }

    // ── (4) A real VIDEO composition: the uploaded sample loop, played inline.
    // Demonstrates the genuine `kind: 'media'` video path (a `<video>` element
    // the player mounts). Muted is left implicit (the signage default); the
    // loop ships a silent track.
    if (videoRef) {
      const videoPlacement: Placement = {
        id: randomUUID().replace(/-/g, ''),
        transform: {
          x: 0,
          y: 0,
          w: SAMPLE_SCREEN_W,
          h: SAMPLE_SCREEN_H,
          zIndex: 0,
        },
        content: { kind: 'media', mediaAssetId: videoRef.id },
        fitMode: 'cover',
        opacity: 1,
      };
      const videoComposition = await compRepo.save(
        compRepo.create({
          organizationId: org.id,
          name: 'Sample motion loop',
          description: null,
          canvasW: SAMPLE_SCREEN_W,
          canvasH: SAMPLE_SCREEN_H,
          backgroundColor: null,
          placements: [videoPlacement],
          audioTrack: null,
          thumbnailUrl: null,
          status: CompositionStatus.PUBLISHED,
          currentVersion: 1,
          isAuto: false,
          isSample: true,
          createdById: userId,
          lastEditedById: userId,
        }),
      );
      compositions.push(videoComposition);
    }

    // ── (6) The per-vertical starter playlist looping all compositions ───────
    const defaults: PlaylistDefaults = {
      itemDurationSeconds: blueprint.playlistItemDurationSeconds,
      transition: { type: TransitionType.FADE, durationMs: 400 },
    };
    const playlist = await playlistRepo.save(
      playlistRepo.create({
        organizationId: org.id,
        createdByUserId: userId,
        name: blueprint.playlistName,
        description: null,
        defaults,
        itemCount: compositions.length,
        totalDurationSeconds:
          compositions.length * blueprint.playlistItemDurationSeconds,
        isSample: true,
      }),
    );

    let position = 0;
    for (const composition of compositions) {
      await itemRepo.save(
        itemRepo.create({
          playlistId: playlist.id,
          compositionId: composition.id,
          position,
          durationSecondsOverride: null,
          transitionOverride: null,
        }),
      );
      position += 1;
    }

    // ── (7) The plan-capped sample screen(s), each bound to the playlist and
    //     named for the vertical (e.g. "Waiting Room Display" / "Hallway
    //     Display"). Sample screens are excluded from the screens limit, so
    //     even FREE (cap 1) gets a placeholder without blocking its real one.
    //     Every screen row must bind to a site (`screens.site_id` is NOT NULL
    //     since the sites migration) — the seeder inserts directly rather than
    //     through ScreensService.create, so resolve the org's default site
    //     INSIDE this transaction, mirroring SitesService.ensureDefaultSite
    //     (default → oldest promoted → lazily created).
    const siteRepo = manager.getRepository(SiteEntity);
    let defaultSite = await siteRepo.findOne({
      where: { organizationId: org.id, isDefault: true },
    });
    if (!defaultSite) {
      const oldest = await siteRepo.findOne({
        where: { organizationId: org.id },
        order: { createdAt: 'ASC' },
      });
      if (oldest) {
        oldest.isDefault = true;
        defaultSite = await siteRepo.save(oldest);
      } else {
        defaultSite = await siteRepo.save(
          siteRepo.create({
            organizationId: org.id,
            name: 'Main site',
            slug: 'main-site',
            timezone: null,
            metadata: {},
            isDefault: true,
          }),
        );
        this.logger.log(
          'Default site ' +
            defaultSite.id +
            ' lazily created for org ' +
            org.id +
            ' during sample seed',
        );
      }
    }

    let screenCount = 0;
    for (const screenName of blueprint.screenNames) {
      await screenRepo.save(
        screenRepo.create({
          organizationId: org.id,
          siteId: defaultSite.id,
          name: screenName,
          slug: 'sample-' + randomUUID().slice(0, 8),
          orientation: ScreenOrientation.LANDSCAPE,
          resolutionW: SAMPLE_SCREEN_W,
          resolutionH: SAMPLE_SCREEN_H,
          status: ScreenStatus.PAIRING,
          enabled: true,
          // Claimed-but-unlocked: the owner can generate a pairing code to
          // attach a real device. No token yet, so the CK constraint holds.
          createdByUserId: userId,
          tokenHash: null,
          currentGroupId: null,
          currentPlaylistId: playlist.id,
          isSample: true,
          metadata: {},
        }),
      );
      screenCount += 1;
    }

    // ── (8) A 2×1 video wall, both zones showing the playlist ────────────────
    await videoWallRepo.save(
      videoWallRepo.create({
        organizationId: org.id,
        name: blueprint.videoWallName,
        virtualW: SAMPLE_SCREEN_W * 2,
        virtualH: SAMPLE_SCREEN_H,
        zones: [
          {
            id: randomUUID().replace(/-/g, ''),
            name: 'Left',
            rect: { x: 0, y: 0, w: SAMPLE_SCREEN_W, h: SAMPLE_SCREEN_H },
            playlistId: playlist.id,
          },
          {
            id: randomUUID().replace(/-/g, ''),
            name: 'Right',
            rect: {
              x: SAMPLE_SCREEN_W,
              y: 0,
              w: SAMPLE_SCREEN_W,
              h: SAMPLE_SCREEN_H,
            },
            playlistId: playlist.id,
          },
        ],
        elements: [],
        isSample: true,
        createdById: userId,
        lastEditedById: userId,
      }),
    );

    return {
      media: mediaCount,
      designs: blueprint.designs.length,
      compositions: compositions.length,
      playlists: 1,
      screens: screenCount,
      videoWalls: 1,
    };
  }

  /**
   * Persist the universal all-widgets showcase inside the caller's transaction:
   * one `isSample` Design per {@link WIDGET_KINDS} entry (each an auto-wrapped
   * Composition), all looped on one UNBOUND `isSample` Playlist. Iterating
   * WIDGET_KINDS (not a hand-maintained list) means a newly added widget kind
   * appears here automatically. Seeds NO media/screens/video-walls.
   */
  private async seedWidgetShowcaseWithin(
    manager: EntityManager,
    orgId: string,
    userId: string,
  ): Promise<{ seeded: SeededSampleSummary; playlistId: string }> {
    const nowIso = new Date().toISOString();
    const designRepo = manager.getRepository(Design);
    const compRepo = manager.getRepository(Composition);
    const playlistRepo = manager.getRepository(Playlist);
    const itemRepo = manager.getRepository(PlaylistItem);

    // ── One design + auto-composition per widget kind (self-extending) ──
    const compositions: Composition[] = [];
    for (const kind of WIDGET_KINDS) {
      const descriptor = WIDGET_DESCRIPTORS[kind];
      const design = await designRepo.save(
        designRepo.create({
          organizationId: orgId,
          name: descriptor.name,
          description: null,
          tags: ['sample', WIDGET_SHOWCASE_TAG],
          width: SAMPLE_SCREEN_W,
          height: SAMPLE_SCREEN_H,
          status: DesignStatus.PUBLISHED,
          thumbnailUrl: null,
          currentVersion: 1,
          canvasData: buildWidgetShowcaseCanvas(kind, nowIso),
          animationData: null,
          isSample: true,
          createdById: userId,
          lastEditedById: userId,
        }),
      );

      const composition = await compRepo.save(
        compRepo.create({
          organizationId: orgId,
          name: descriptor.name,
          description: null,
          canvasW: SAMPLE_SCREEN_W,
          canvasH: SAMPLE_SCREEN_H,
          backgroundColor: null,
          placements: [
            {
              id: randomUUID().replace(/-/g, ''),
              transform: {
                x: 0,
                y: 0,
                w: SAMPLE_SCREEN_W,
                h: SAMPLE_SCREEN_H,
                zIndex: 0,
              },
              content: { kind: 'design', designId: design.id },
              fitMode: 'contain',
              opacity: 1,
            },
          ],
          audioTrack: null,
          thumbnailUrl: null,
          status: CompositionStatus.PUBLISHED,
          currentVersion: 1,
          isAuto: true,
          isSample: true,
          createdById: userId,
          lastEditedById: userId,
        }),
      );
      compositions.push(composition);
    }

    // ── One UNBOUND playlist looping every widget slide ──
    const defaults: PlaylistDefaults = {
      itemDurationSeconds: WIDGET_SHOWCASE_ITEM_SECONDS,
      transition: { type: TransitionType.FADE, durationMs: 400 },
    };
    const playlist = await playlistRepo.save(
      playlistRepo.create({
        organizationId: orgId,
        createdByUserId: userId,
        name: WIDGET_SHOWCASE_PLAYLIST_NAME,
        description: null,
        defaults,
        itemCount: compositions.length,
        totalDurationSeconds: compositions.length * WIDGET_SHOWCASE_ITEM_SECONDS,
        isSample: true,
      }),
    );

    let position = 0;
    for (const composition of compositions) {
      await itemRepo.save(
        itemRepo.create({
          playlistId: playlist.id,
          compositionId: composition.id,
          position,
          durationSecondsOverride: null,
          transitionOverride: null,
        }),
      );
      position += 1;
    }

    return {
      seeded: {
        media: 0,
        designs: compositions.length,
        compositions: compositions.length,
        playlists: 1,
        screens: 0,
        videoWalls: 0,
      },
      playlistId: playlist.id,
    };
  }

  /**
   * Remove a PRIOR all-widgets showcase so a re-seed replaces (never duplicates)
   * it. The prior showcase is found by walking its anchor playlist(s) — sample
   * playlists named {@link WIDGET_SHOWCASE_PLAYLIST_NAME} — down to the
   * compositions their items reference and the designs those compositions place.
   * Deletion is FK-safe AND adopt-aware:
   *
   *  - Playlists are deleted first; `playlist_items` CASCADE from the playlist.
   *  - A prior composition is deleted ONLY if it is still `isSample` AND no
   *    surviving `playlist_item` references it (the RESTRICT FK on
   *    `playlist_items.composition_id` would otherwise 500). A composition the
   *    owner wove into a real playlist is left intact.
   *  - A prior design is deleted ONLY if it is still `isSample` AND not
   *    referenced by any surviving composition (the CASCADE FK on
   *    `composition_design_refs.design_id` would otherwise strip a real
   *    composition's reverse-index row). An adopted design is left intact.
   *
   * Runs inside the caller's transaction. A no-op when no prior showcase exists.
   */
  private async removePriorWidgetShowcase(
    manager: EntityManager,
    orgId: string,
  ): Promise<void> {
    const designRepo = manager.getRepository(Design);
    const compRepo = manager.getRepository(Composition);
    const playlistRepo = manager.getRepository(Playlist);
    const itemRepo = manager.getRepository(PlaylistItem);

    const priorPlaylists = await playlistRepo.find({
      where: {
        organizationId: orgId,
        isSample: true,
        name: WIDGET_SHOWCASE_PLAYLIST_NAME,
      },
      select: { id: true },
    });
    if (priorPlaylists.length === 0) {
      return;
    }
    const playlistIds = priorPlaylists.map((p) => p.id);

    // Walk the anchor playlists → the compositions their items reference.
    const priorItems = await itemRepo.find({
      where: { playlistId: In(playlistIds) },
      select: { compositionId: true },
    });
    const priorCompIds = [
      ...new Set(
        priorItems
          .map((i) => i.compositionId)
          .filter((id): id is string => id !== null),
      ),
    ];

    // Walk those compositions → the designs they place (from the placements
    // JSONB — the same reference the player resolves content from).
    const priorDesignIds = new Set<string>();
    if (priorCompIds.length > 0) {
      const priorComps = await compRepo.find({
        where: { id: In(priorCompIds) },
        select: { id: true, placements: true },
      });
      for (const comp of priorComps) {
        for (const placement of comp.placements ?? []) {
          if (placement.content.kind === 'design') {
            priorDesignIds.add(placement.content.designId);
          }
        }
      }
    }

    // Delete the anchor playlists — playlist_items CASCADE from the playlist.
    await playlistRepo.delete({ id: In(playlistIds) });

    // Delete prior compositions still flagged sample AND no longer referenced by
    // a surviving playlist_item (RESTRICT-FK-safe; adopted comps are left).
    if (priorCompIds.length > 0) {
      const survivingItems = await itemRepo.find({
        where: { compositionId: In(priorCompIds) },
        select: { compositionId: true },
      });
      const stillReferenced = new Set(
        survivingItems.map((i) => i.compositionId),
      );
      const deletableCompIds = priorCompIds.filter(
        (id) => !stillReferenced.has(id),
      );
      if (deletableCompIds.length > 0) {
        await compRepo.delete({
          organizationId: orgId,
          isSample: true,
          id: In(deletableCompIds),
        });
      }
    }

    // Delete prior designs still flagged sample AND not referenced by a
    // surviving composition (CASCADE-FK-safe; adopted designs are left).
    if (priorDesignIds.size > 0) {
      const referenced = await this.findDesignIdsReferencedByAnyComposition(
        manager,
        [...priorDesignIds],
      );
      const deletableDesignIds = [...priorDesignIds].filter(
        (id) => !referenced.has(id),
      );
      if (deletableDesignIds.length > 0) {
        await designRepo.delete({
          organizationId: orgId,
          isSample: true,
          id: In(deletableDesignIds),
        });
      }
    }
  }

  /**
   * Of the given design ids, return those still referenced by ANY composition
   * via the materialized `composition_design_refs` reverse index — used to spare
   * a design the owner adopted into real content from a showcase re-seed's
   * delete (deleting it would CASCADE-strip that composition's ref row). Empty
   * input ⇒ empty result.
   */
  private async findDesignIdsReferencedByAnyComposition(
    manager: EntityManager,
    designIds: string[],
  ): Promise<Set<string>> {
    if (designIds.length === 0) {
      return new Set<string>();
    }
    const placeholders = designIds
      .map((_, i) => '$' + String(i + 1))
      .join(', ');
    const rows = (await manager.query(
      `SELECT DISTINCT "design_id" AS "designId"
         FROM "composition_design_refs"
        WHERE "design_id" IN (${placeholders})`,
      designIds,
    )) as Array<{ designId: string }>;
    return new Set(rows.map((r) => r.designId));
  }

  /**
   * Upload + persist the four brand IMAGE assets that back the showcase
   * designs. The bytes are decoded from the bundled base64 catalog (never read
   * from disk) and uploaded to object storage; the row is then inserted via the
   * transaction-bound `mediaRepo`. A storage failure for one asset is logged and
   * that asset is skipped (its design falls back to a flat brand background) —
   * object storage has no transactional rollback, so a partial upload must never
   * abort the whole seed. Returns the runtime map (key → { id, url }).
   */
  /**
   * Find-or-create the content blob for a seeded sample asset and return its id
   * (finding #13). Sample bytes are content-addressed like every other upload so
   * the per-blob storage quota counts them ONCE the sample is adopted into real
   * content (an `isSample` row contributes nothing, but once promoted it must
   * become countable — which requires a linked blob). Keyed by a deterministic
   * synthetic checksum `sample:<orgId>:<catalogKey>` so a re-seed reuses the
   * blob and it never collides with a real upload's sha256 on the
   * `(org, checksum)` constraint. Mirrors office-convert.service.ts.
   *
   * Runs on the transaction-bound `MediaContent` repo (derived from the passed
   * media repo's manager) so it participates in the seed transaction.
   */
  private async seedSampleBlob(
    mediaRepo: Repository<MediaAsset>,
    params: {
      orgId: string;
      catalogKey: string;
      storageKey: string;
      mimeType: string;
      fileSize: number;
      width: number | null;
      height: number | null;
      duration: number | null;
    },
  ): Promise<string> {
    const contentRepo = mediaRepo.manager.getRepository(MediaContent);
    const checksum = createHash('sha256')
      .update('sample:' + params.orgId + ':' + params.catalogKey)
      .digest('hex');

    const existing = await contentRepo.findOne({
      where: { organizationId: params.orgId, checksumSha256: checksum },
    });
    if (existing) {
      existing.storageKey = params.storageKey;
      existing.mimeType = params.mimeType;
      existing.fileSize = params.fileSize;
      existing.width = params.width;
      existing.height = params.height;
      existing.duration = params.duration;
      existing.status = 'ready';
      existing.transcodeStatus = 'skipped';
      existing.lastReferencedAt = new Date();
      const saved = await contentRepo.save(existing);
      return saved.id;
    }

    const blob = await contentRepo.save(
      contentRepo.create({
        id: randomUUID(),
        organizationId: params.orgId,
        checksumSha256: checksum,
        storageKey: params.storageKey,
        mimeType: params.mimeType,
        fileSize: params.fileSize,
        width: params.width,
        height: params.height,
        duration: params.duration,
        thumbnailUrl: null,
        renditions: [],
        hlsManifestKey: null,
        transcodeStatus: 'skipped',
        optimizedVariants: null,
        status: 'ready',
        lastReferencedAt: new Date(),
      }),
    );
    return blob.id;
  }

  private async seedMediaLibrary(
    mediaRepo: Repository<MediaAsset>,
    orgId: string,
    userId: string,
    pendingMediaJobs: MediaJobData[],
  ): Promise<SeededMediaMap> {
    const map: Partial<Record<ShowcaseMediaKey | 'embed', SeededMediaRef>> = {};
    for (const asset of SAMPLE_MEDIA_ASSETS) {
      // Only the brand IMAGE assets back the showcase design canvases. The
      // VIDEO asset is uploaded + placed separately (see `seedSampleVideo`).
      if (asset.mediaType !== 'image') {
        continue;
      }
      const mediaId = randomUUID();
      const storageKey = 'org/' + orgId + '/media/' + mediaId + '.webp';
      const buffer = sampleAssetBuffer(asset);

      let url: string;
      let resolvedKey: string;
      try {
        const put = await this.storage.putObject(
          storageKey,
          buffer,
          asset.mimeType,
          buffer.byteLength,
        );
        url = put.url;
        resolvedKey = put.storageKey;
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Sample media upload failed for ' +
            asset.key +
            ' (org ' +
            orgId +
            '): ' +
            err.message +
            ' — skipping this image, its design will use a flat background.',
        );
        continue;
      }

      // Content-addressed storage (finding #13): every bytes-backed media row
      // MUST link a media_contents blob, or the per-blob storage quota
      // under-counts it after adopt-on-reference promotes the sample to real.
      // Find-or-create the blob for these sample bytes (deterministic synthetic
      // checksum) and set contentId, mirroring office-convert.service.ts.
      const contentId = await this.seedSampleBlob(mediaRepo, {
        orgId,
        catalogKey: asset.key,
        storageKey: resolvedKey,
        mimeType: asset.mimeType,
        fileSize: buffer.byteLength,
        width: asset.width,
        height: asset.height,
        duration: null,
      });

      const saved = await mediaRepo.save(
        mediaRepo.create({
          id: mediaId,
          organizationId: orgId,
          fileName: asset.fileName,
          originalName: asset.fileName,
          mediaType: MediaType.IMAGE,
          mimeType: asset.mimeType,
          fileSize: buffer.byteLength,
          width: asset.width,
          height: asset.height,
          duration: null,
          url,
          // NEVER `thumbnailUrl: url` — stamping the full-resolution original
          // as its own "thumbnail" defeats every preview tier. NULL until the
          // media worker authors the real 640w thumbnail (job queued below,
          // enqueued post-commit); the grid shows its fallback until then.
          thumbnailUrl: null,
          storageKey: resolvedKey,
          checksumSha256: null,
          contentId,
          tags: ['sample'],
          status: MediaAssetStatus.READY,
          uploadedByUserId: userId,
          isSample: true,
        }),
      );
      // Run the sample through the normal media pipeline (thumbnail +
      // webp/avif variants) — enqueued by the caller AFTER commit.
      pendingMediaJobs.push({
        mediaId: saved.id,
        organizationId: orgId,
        mimeType: asset.mimeType,
        storageKey: resolvedKey,
        contentId,
      });
      // The canvas embeds this URL directly as the fabric image `src`; the raw
      // bucket URL is not public (403), so hand the builder a presigned GET.
      let canvasSrc = url;
      try {
        canvasSrc = await this.storage.getPresignedUrl(
          resolvedKey,
          SAMPLE_IMAGE_URL_TTL_SECONDS,
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Sample media presign failed for ' +
            asset.key +
            ' (org ' +
            orgId +
            '): ' +
            err.message +
            ' — design will reference the unsigned URL.',
        );
      }
      map[asset.key as ShowcaseMediaKey] = { id: saved.id, url: canvasSrc };
    }
    return map as SeededMediaMap;
  }

  /**
   * Upload + persist the bundled brand VIDEO loop (a ~8s 1280×720 H.264/AAC
   * MP4) as a real `MediaType.VIDEO` sample asset, so the seeded workspace
   * demonstrates an actual playing video file — not just an embedded YouTube
   * spot. The bytes are decoded from the same bundled base64 catalog and
   * uploaded to object storage; the row is inserted via the transaction-bound
   * `mediaRepo`. A storage failure is logged and swallowed (returns null) so a
   * dead bucket never aborts the whole seed — the workspace just omits the
   * video placement. Returns the runtime ref (id + presigned GET URL), or null.
   */
  private async seedSampleVideo(
    mediaRepo: Repository<MediaAsset>,
    orgId: string,
    userId: string,
    pendingMediaJobs: MediaJobData[],
  ): Promise<SeededMediaRef | null> {
    const asset = SAMPLE_MEDIA_ASSETS.find((a) => a.mediaType === 'video');
    if (!asset) {
      this.logger.warn(
        'No sample VIDEO asset bundled; skipping sample video for org ' + orgId,
      );
      return null;
    }

    const mediaId = randomUUID();
    const storageKey = 'org/' + orgId + '/media/' + mediaId + '.mp4';
    const buffer = sampleAssetBuffer(asset);

    let url: string;
    let resolvedKey: string;
    try {
      const put = await this.storage.putObject(
        storageKey,
        buffer,
        asset.mimeType,
        buffer.byteLength,
      );
      url = put.url;
      resolvedKey = put.storageKey;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Sample video upload failed (org ' +
          orgId +
          '): ' +
          err.message +
          ' — skipping the sample video placement.',
      );
      return null;
    }

    // Content-addressed storage (finding #13): link a media_contents blob so the
    // per-blob quota counts these bytes once the sample is adopted into real
    // content. Same find-or-create as the image path.
    const contentId = await this.seedSampleBlob(mediaRepo, {
      orgId,
      catalogKey: asset.key,
      storageKey: resolvedKey,
      mimeType: asset.mimeType,
      fileSize: buffer.byteLength,
      width: asset.width,
      height: asset.height,
      duration: asset.durationSeconds ?? null,
    });

    const saved = await mediaRepo.save(
      mediaRepo.create({
        id: mediaId,
        organizationId: orgId,
        fileName: asset.fileName,
        originalName: asset.fileName,
        mediaType: MediaType.VIDEO,
        mimeType: asset.mimeType,
        fileSize: buffer.byteLength,
        width: asset.width,
        height: asset.height,
        duration: asset.durationSeconds ?? null,
        url,
        thumbnailUrl: null,
        storageKey: resolvedKey,
        checksumSha256: null,
        contentId,
        tags: ['sample'],
        status: MediaAssetStatus.READY,
        uploadedByUserId: userId,
        isSample: true,
      }),
    );
    // Run the sample video through the normal media pipeline (poster thumbnail
    // + HLS ladder) — enqueued by the caller AFTER commit.
    pendingMediaJobs.push({
      mediaId: saved.id,
      organizationId: orgId,
      mimeType: asset.mimeType,
      storageKey: resolvedKey,
      contentId,
    });

    // The player resolves a placed media asset's URL by id at config time, so a
    // raw (unsigned, 403-on-direct-GET) URL on the row is fine. But return a
    // presigned GET so any immediate dashboard preview also renders.
    let previewUrl = url;
    try {
      previewUrl = await this.storage.getPresignedUrl(
        resolvedKey,
        SAMPLE_IMAGE_URL_TTL_SECONDS,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Sample video presign failed (org ' +
          orgId +
          '): ' +
          err.message +
          ' — preview will reference the unsigned URL.',
      );
    }
    return { id: saved.id, url: previewUrl };
  }

}
