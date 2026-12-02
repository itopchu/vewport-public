import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { ObjectLiteral, Repository, SelectQueryBuilder } from 'typeorm';
import type { EnvConfig } from '../../config/app.config';
import type { ResolvedComposition } from '@vewport/shared-types';
import { MediaUrlSigner } from '../media/services/media-url-signer.service';
import { extractKeyFromUrl } from '../media/media-keys';
import { MediaAsset } from '../media/entities/media-asset.entity';
import { Design } from '../designs/entities/design.entity';
import { VideoWall } from '../video-walls/entities/video-wall.entity';
import { VideoWallTile } from '../video-walls/entities/video-wall-tile.entity';
import { Playlist } from '../playlists/entities/playlist.entity';
import { PlaylistItem } from '../playlists/entities/playlist-item.entity';
import { Screen } from '../screens/entities/screen.entity';
import { Composition } from '../compositions/entities/composition.entity';
import { CompositionsService } from '../compositions/compositions.service';
import { PreviewRecording } from '../preview-recordings/entities/preview-recording.entity';
import { PreviewRecordingsService } from '../preview-recordings/preview-recordings.service';
import { Organization } from '../organizations/entities/organization.entity';
import { resolveFreeExpiresAt } from '../organizations/organizations.service';
import { User } from '../users/entities/user.entity';
import { likeContains } from '../../common/util/like-escape';
import type { AdminContentQueryDto, AdminPickerQueryDto } from './dto/admin-content-query.dto';
import type {
  AdminCompositionDetail,
  AdminCompositionRow,
  AdminContentPage,
  AdminDesignDetail,
  AdminDesignRow,
  AdminMediaDetail,
  AdminOrgContentCounts,
  AdminOrgSummaryWithCounts,
  AdminPlaylistDetail,
  AdminPlaylistItemDetail,
  AdminRecordingDetail,
  AdminRecordingRow,
  AdminScreenDetail,
  AdminVideoWallDetail,
  AdminVideoWallRow,
  AdminMediaRow,
  AdminOrgSummary,
  AdminPlaylistRow,
  AdminScreenRow,
  AdminUserAccountRow,
  AdminUserSummary,
} from './types/admin-content-rows';

interface KeysetCursor {
  createdAt: string;
  id: string;
}

function encodeCursor(c: KeysetCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): KeysetCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<KeysetCursor>;
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('malformed cursor payload');
    }
    return parsed as KeysetCursor;
  } catch {
    throw new BadRequestException('Invalid pagination cursor');
  }
}

/** Raw row returned by every cross-org list query. The shape matches
 *  the addSelect list in each query — keep them in lock-step. */
interface RawAdminRow {
  org_id: string;
  org_name: string;
  owner_id: string | null;
  owner_email: string | null;
  owner_first_name: string | null;
  owner_last_name: string | null;
}

function ownerFromRaw(raw: RawAdminRow): AdminUserSummary | null {
  if (raw.owner_id === null) return null;
  return {
    id: raw.owner_id,
    email: raw.owner_email ?? '',
    firstName: raw.owner_first_name ?? '',
    lastName: raw.owner_last_name ?? '',
  };
}

/**
 * Map an Organization row onto the console's {@link AdminOrgSummary} —
 * the ONE place the wire shape is assembled, shared by the org picker,
 * the drill-down header, and the moderation free-period endpoint so the
 * three can never drift. The free-period fields carry the RESOLVED
 * expiry (stored column or lazy createdAt default) plus its source, so
 * the console shows exactly what enforcement (`isFreeExpired`) sees.
 */
export function toAdminOrgSummary(org: Organization): AdminOrgSummary {
  const resolvedFreeExpiresAt = resolveFreeExpiresAt(org);
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    plan: org.plan,
    createdAt: org.createdAt.toISOString(),
    suspendedAt: org.suspendedAt ? org.suspendedAt.toISOString() : null,
    suspendedReason: org.suspendedReason,
    stripeCustomerId: org.stripeCustomerId,
    freeExpiresAt: resolvedFreeExpiresAt
      ? resolvedFreeExpiresAt.toISOString()
      : null,
    freeExpiresAtSource:
      resolvedFreeExpiresAt === null
        ? null
        : org.freeExpiresAt
          ? 'stored'
          : 'derived',
  };
}

/**
 * SUPER_ADMIN cross-org read service. Lives in the admin module rather
 * than each entity service so the per-org services stay focused on
 * tenant-isolated behaviour. Every method here is gated upstream by
 * `SystemRoleGuard` — the service itself trusts the caller.
 */
@Injectable()
export class AdminContentService {
  private readonly logger = new Logger(AdminContentService.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(Design)
    private readonly designRepo: Repository<Design>,
    @InjectRepository(VideoWall)
    private readonly videoWallRepo: Repository<VideoWall>,
    @InjectRepository(VideoWallTile)
    private readonly videoWallTileRepo: Repository<VideoWallTile>,
    @InjectRepository(Playlist)
    private readonly playlistRepo: Repository<Playlist>,
    @InjectRepository(PlaylistItem)
    private readonly playlistItemRepo: Repository<PlaylistItem>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    @InjectRepository(Composition)
    private readonly compositionRepo: Repository<Composition>,
    @InjectRepository(PreviewRecording)
    private readonly recordingRepo: Repository<PreviewRecording>,
    @InjectRepository(Organization)
    private readonly orgRepo: Repository<Organization>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly mediaSigner: MediaUrlSigner,
    // Reuse the per-org services for the org-spanning resolve / playback logic
    // (we always pass `{ isSuperAdmin: true }` once the row's org is known) so
    // the admin path never duplicates a media-signing or tree-resolution walk.
    private readonly compositions: CompositionsService,
    private readonly recordings: PreviewRecordingsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /**
   * Sign the EXACT object a media row's stored `thumbnail_url` references, for
   * cross-org admin display. The raw stored URL points at the private bucket /
   * token gateway and 403s on a direct browser GET, so we recover its
   * bucket-relative key (drop host + the leading bucket segment) and re-sign it
   * through the same signer the tenant app uses. We sign the STORED key
   * verbatim rather than re-deriving a `thumbnails/…` key, because for images
   * the stored thumbnail IS the original object and a re-derived key may not
   * exist. Returns null (→ fallback icon) when absent or on any failure.
   */
  private async signStoredThumbnail(
    storedUrl: string | null,
  ): Promise<string | null> {
    if (!storedUrl) return null;
    const key = extractKeyFromUrl(storedUrl);
    if (!key) return null;
    const bucket = this.config.get('STORAGE_BUCKET', { infer: true });
    const relative =
      bucket && key.startsWith(bucket + '/')
        ? key.slice(bucket.length + 1)
        : key;
    return this.mediaSigner.signKey(relative).catch((err: unknown) => {
      this.logger.warn(
        'admin thumbnail sign failed: ' +
          (err instanceof Error ? err.message : String(err)),
      );
      return null;
    });
  }

  // ------------------------------------------------------------
  // Pickers
  // ------------------------------------------------------------

  async listOrgs(query: AdminPickerQueryDto): Promise<AdminOrgSummary[]> {
    const qb = this.orgRepo
      .createQueryBuilder('o')
      .select([
        'o.id',
        'o.name',
        'o.slug',
        'o.plan',
        'o.createdAt',
        'o.suspendedAt',
        'o.suspendedReason',
        'o.stripeCustomerId',
        // Free-period resolution inputs (plan + createdAt are selected above).
        'o.freeExpiresAt',
      ])
      // The reserved platform org (ADR 186) is infrastructure, not a customer:
      // it has no members and holds only the global-font copies. Every picker
      // that lists "an org to act on" must skip it.
      .where('o.isPlatform = false')
      .orderBy('o.name', 'ASC')
      .take(200);
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(o.name) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    const rows = await qb.getMany();
    return rows.map((o) => toAdminOrgSummary(o));
  }

  async listUsers(query: AdminPickerQueryDto): Promise<AdminUserSummary[]> {
    // If orgId is supplied, intersect with the org's membership roster
    // so SUPER_ADMIN sees only users actually attached to that org. No
    // org filter -> every platform user (capped).
    const qb = this.userRepo
      .createQueryBuilder('u')
      .select(['u.id', 'u.email', 'u.firstName', 'u.lastName'])
      .orderBy('u.email', 'ASC')
      .take(200);
    if (query.orgId !== undefined) {
      qb.innerJoin(
        'memberships',
        'm',
        'm.user_id = u.id AND m.organization_id = :orgId',
        { orgId: query.orgId },
      );
    }
    if (query.q !== undefined && query.q.length > 0) {
      const like = likeContains(query.q);
      qb.andWhere(
        "(LOWER(u.email) LIKE :q ESCAPE '\\' OR LOWER(u.firstName) LIKE :q ESCAPE '\\' OR LOWER(u.lastName) LIKE :q ESCAPE '\\')",
        { q: like },
      );
    }
    const rows = await qb.getMany();
    return rows.map((u) => ({
      id: u.id,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
    }));
  }

  /**
   * Cross-org user roster for the platform governance (Users) tab. Keyset-
   * paginated newest-first (`createdAt DESC, id DESC`) on the SAME opaque
   * `{ createdAt, id }` cursor the content listings use, so an admin can browse
   * the whole roster past the old 200 cap. Carries the global-ban state
   * (`disabled_at`/`disabled_reason`) so the staff console can show the disabled
   * badge + Disable/Enable toggle, and keeps the case-insensitive email/name
   * search (which composes with the cursor). Deleted (anonymised) accounts are
   * excluded — they are already permanently locked out, so a ban toggle on them
   * is meaningless.
   */
  async listUserAccounts(
    query: AdminContentQueryDto,
  ): Promise<AdminContentPage<AdminUserAccountRow>> {
    const qb = this.userRepo
      .createQueryBuilder('u')
      .select([
        'u.id',
        'u.email',
        'u.firstName',
        'u.lastName',
        'u.disabledAt',
        'u.disabledReason',
        'u.createdAt',
      ])
      .where('u.deletedAt IS NULL')
      .orderBy('u.createdAt', 'DESC')
      .addOrderBy('u.id', 'DESC')
      .take(query.pageSize + 1);
    if (query.q !== undefined && query.q.length > 0) {
      const like = likeContains(query.q);
      qb.andWhere(
        "(LOWER(u.email) LIKE :q ESCAPE '\\' OR LOWER(u.firstName) LIKE :q ESCAPE '\\' OR LOWER(u.lastName) LIKE :q ESCAPE '\\')",
        { q: like },
      );
    }
    this.applyKeysetCursor(qb, 'u', query.cursor);

    const entities = await qb.getMany();
    const rows: AdminUserAccountRow[] = entities.map((u) => ({
      id: u.id,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
      disabledAt: u.disabledAt ? u.disabledAt.toISOString() : null,
      disabledReason: u.disabledReason,
      createdAt: u.createdAt.toISOString(),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  // ------------------------------------------------------------
  // Content listings
  // ------------------------------------------------------------

  async listMedia(query: AdminContentQueryDto): Promise<AdminContentPage<AdminMediaRow>> {
    const qb = this.mediaRepo
      .createQueryBuilder('m')
      .innerJoin(Organization, 'o', 'o.id = m.organizationId')
      .leftJoin(User, 'u', 'u.id = m.uploadedByUserId')
      .select([
        'm.id',
        'm.fileName',
        'm.mediaType',
        'm.fileSize',
        'm.status',
        'm.thumbnailUrl',
        'm.optimizedVariants',
        'm.disabledAt',
        'm.disabledReason',
        'm.organizationId',
        'm.createdAt',
        'm.updatedAt',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .addSelect('u.id', 'owner_id')
      .addSelect('u.email', 'owner_email')
      .addSelect('u.firstName', 'owner_first_name')
      .addSelect('u.lastName', 'owner_last_name')
      .orderBy('m.createdAt', 'DESC')
      .addOrderBy('m.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 'm', query.orgId);
    this.applyCreatedAtRange(qb, 'm', query);
    if (query.userId !== undefined) {
      qb.andWhere('m.uploadedByUserId = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(m.fileName) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    this.applyKeysetCursor(qb, 'm', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<RawAdminRow>();
    // Sign each thumbnail per-request — the stored URL points at the private
    // bucket / token gateway and 403s on a raw GET. Failures downgrade to null
    // (the admin grid shows its fallback icon).
    const signedThumbs = await Promise.all(
      entities.map((m) => this.signStoredThumbnail(m.thumbnailUrl)),
    );
    // Low-res preview program: sign each row's optimizer manifest too, so the
    // admin grid can render a right-sized variant rung. Per-rung failures are
    // dropped inside the signer (never thrown) — a row without variants (or
    // whose every rung failed) carries null.
    const signedVariants = await Promise.all(
      entities.map((m) =>
        this.mediaSigner.signOptimizedVariants(m.optimizedVariants ?? null),
      ),
    );
    const rows: AdminMediaRow[] = entities.map((m, i) => ({
      id: m.id,
      organizationId: m.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
      fileName: m.fileName,
      mediaType: m.mediaType,
      fileSize: m.fileSize,
      status: m.status,
      thumbnailUrl: signedThumbs[i],
      optimizedVariants: signedVariants[i] ?? null,
      disabledAt: m.disabledAt ? m.disabledAt.toISOString() : null,
      disabledReason: m.disabledReason,
      owner: ownerFromRaw(raw[i]),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  async listDesigns(query: AdminContentQueryDto): Promise<AdminContentPage<AdminDesignRow>> {
    const qb = this.designRepo
      .createQueryBuilder('d')
      .innerJoin(Organization, 'o', 'o.id = d.organizationId')
      .leftJoin(User, 'u', 'u.id = d.createdById')
      .select([
        'd.id',
        'd.name',
        'd.status',
        'd.width',
        'd.height',
        'd.thumbnailUrl',
        'd.disabledAt',
        'd.disabledReason',
        'd.organizationId',
        'd.createdAt',
        'd.updatedAt',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .addSelect('u.id', 'owner_id')
      .addSelect('u.email', 'owner_email')
      .addSelect('u.firstName', 'owner_first_name')
      .addSelect('u.lastName', 'owner_last_name')
      .orderBy('d.createdAt', 'DESC')
      .addOrderBy('d.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 'd', query.orgId);
    this.applyCreatedAtRange(qb, 'd', query);
    if (query.userId !== undefined) {
      qb.andWhere('d.createdById = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(d.name) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    this.applyKeysetCursor(qb, 'd', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<RawAdminRow>();
    const rows: AdminDesignRow[] = entities.map((d, i) => ({
      id: d.id,
      organizationId: d.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      name: d.name,
      status: d.status,
      width: d.width,
      height: d.height,
      // Design previews are rendered client-side from canvas data in the tenant
      // app; the stored `thumbnail_url` is an unreliable local `/uploads/…` path
      // that doesn't resolve on the admin origin. Null it so the admin grid
      // shows a clean type icon rather than a broken image. (Server-rendered
      // cross-org design previews are a deliberate future enhancement.)
      thumbnailUrl: null,
      disabledAt: d.disabledAt ? d.disabledAt.toISOString() : null,
      disabledReason: d.disabledReason,
      owner: ownerFromRaw(raw[i]),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  async listVideoWalls(query: AdminContentQueryDto): Promise<AdminContentPage<AdminVideoWallRow>> {
    const qb = this.videoWallRepo
      .createQueryBuilder('l')
      .innerJoin(Organization, 'o', 'o.id = l.organizationId')
      .leftJoin(User, 'u', 'u.id = l.createdById')
      .select([
        'l.id',
        'l.name',
        'l.organizationId',
        'l.createdAt',
        'l.updatedAt',
        'l.zones',
        'l.elements',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .addSelect('u.id', 'owner_id')
      .addSelect('u.email', 'owner_email')
      .addSelect('u.firstName', 'owner_first_name')
      .addSelect('u.lastName', 'owner_last_name')
      .orderBy('l.createdAt', 'DESC')
      .addOrderBy('l.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 'l', query.orgId);
    this.applyCreatedAtRange(qb, 'l', query);
    if (query.userId !== undefined) {
      qb.andWhere('l.createdById = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(l.name) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    this.applyKeysetCursor(qb, 'l', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<RawAdminRow>();
    const tileCounts = await this.countTilesForWalls(entities.map((l) => l.id));
    const rows: AdminVideoWallRow[] = entities.map((l, i) => ({
      id: l.id,
      organizationId: l.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      createdAt: l.createdAt.toISOString(),
      updatedAt: l.updatedAt.toISOString(),
      name: l.name,
      zoneCount: Array.isArray(l.zones) ? l.zones.length : 0,
      elementCount: Array.isArray(l.elements) ? l.elements.length : 0,
      tileCount: tileCounts.get(l.id) ?? 0,
      owner: ownerFromRaw(raw[i]),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  async listPlaylists(query: AdminContentQueryDto): Promise<AdminContentPage<AdminPlaylistRow>> {
    const qb = this.playlistRepo
      .createQueryBuilder('p')
      .innerJoin(Organization, 'o', 'o.id = p.organizationId')
      .leftJoin(User, 'u', 'u.id = p.createdByUserId')
      .select([
        'p.id',
        'p.name',
        'p.organizationId',
        'p.createdAt',
        'p.updatedAt',
        'p.itemCount',
        'p.totalDurationSeconds',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .addSelect('u.id', 'owner_id')
      .addSelect('u.email', 'owner_email')
      .addSelect('u.firstName', 'owner_first_name')
      .addSelect('u.lastName', 'owner_last_name')
      .orderBy('p.createdAt', 'DESC')
      .addOrderBy('p.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 'p', query.orgId);
    this.applyCreatedAtRange(qb, 'p', query);
    if (query.userId !== undefined) {
      qb.andWhere('p.createdByUserId = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(p.name) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    this.applyKeysetCursor(qb, 'p', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<RawAdminRow>();
    const rows: AdminPlaylistRow[] = entities.map((p, i) => ({
      id: p.id,
      organizationId: p.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      name: p.name,
      itemCount: p.itemCount,
      totalDurationSeconds: p.totalDurationSeconds,
      owner: ownerFromRaw(raw[i]),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  async listScreens(query: AdminContentQueryDto): Promise<AdminContentPage<AdminScreenRow>> {
    // Screen.createdByUserId is nullable — unclaimed-pool screens have
    // NULL creator (the three-state model documented on the entity).
    // A LEFT JOIN to playlists pre-hydrates the current-playlist name
    // (same pattern as ScreensService.findAll; Phase 7 dropped the
    // direct design / livestream slots — content resolves via a playlist).
    const qb = this.screenRepo
      .createQueryBuilder('s')
      .innerJoin(Organization, 'o', 'o.id = s.organizationId')
      .leftJoin(User, 'u', 'u.id = s.createdByUserId')
      .leftJoin(Playlist, 'pl', 'pl.id = s.currentPlaylistId AND pl.organizationId = s.organizationId')
      .select([
        's.id',
        's.name',
        's.slug',
        's.status',
        's.enabled',
        's.moderationDisabledAt',
        's.moderationDisabledReason',
        's.tokenHash',
        's.resolutionW',
        's.resolutionH',
        's.currentPlaylistId',
        's.lastSeenAt',
        's.organizationId',
        's.createdAt',
        's.updatedAt',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .addSelect('u.id', 'owner_id')
      .addSelect('u.email', 'owner_email')
      .addSelect('u.firstName', 'owner_first_name')
      .addSelect('u.lastName', 'owner_last_name')
      .addSelect('pl.name', 'current_playlist_name')
      .orderBy('s.createdAt', 'DESC')
      .addOrderBy('s.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 's', query.orgId);
    this.applyCreatedAtRange(qb, 's', query);
    if (query.userId !== undefined) {
      qb.andWhere('s.createdByUserId = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere(
        "(LOWER(s.name) LIKE :q ESCAPE '\\' OR LOWER(s.slug) LIKE :q ESCAPE '\\')",
        {
          q: likeContains(query.q),
        },
      );
    }
    this.applyKeysetCursor(qb, 's', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<RawAdminRow & { current_playlist_name: string | null }>();
    const rows: AdminScreenRow[] = entities.map((s, i) => ({
      id: s.id,
      organizationId: s.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      name: s.name,
      slug: s.slug,
      status: s.status,
      paired: s.tokenHash !== null,
      enabled: s.enabled,
      moderationDisabledAt: s.moderationDisabledAt
        ? s.moderationDisabledAt.toISOString()
        : null,
      moderationDisabledReason: s.moderationDisabledReason,
      resolutionW: s.resolutionW,
      resolutionH: s.resolutionH,
      currentPlaylistId: s.currentPlaylistId,
      currentPlaylistName: raw[i]?.current_playlist_name ?? null,
      lastSeenAt: s.lastSeenAt ? s.lastSeenAt.toISOString() : null,
      owner: ownerFromRaw(raw[i]),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  async listCompositions(
    query: AdminContentQueryDto,
  ): Promise<AdminContentPage<AdminCompositionRow>> {
    // `placementCount` is computed in SQL via jsonb_array_length so the layout
    // blob is NEVER serialized into the list page (mirrors the per-org list's
    // placements-excluded select). Auto-wrappers (`isAuto`) are intentionally
    // INCLUDED — staff see the full cross-org footprint, not the curated
    // library view.
    const qb = this.compositionRepo
      .createQueryBuilder('c')
      .innerJoin(Organization, 'o', 'o.id = c.organizationId')
      .leftJoin(User, 'u', 'u.id = c.createdById')
      .select([
        'c.id',
        'c.name',
        'c.status',
        'c.organizationId',
        'c.createdAt',
        'c.updatedAt',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .addSelect('u.id', 'owner_id')
      .addSelect('u.email', 'owner_email')
      .addSelect('u.firstName', 'owner_first_name')
      .addSelect('u.lastName', 'owner_last_name')
      .addSelect('COALESCE(jsonb_array_length(c.placements), 0)', 'placement_count')
      .orderBy('c.createdAt', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 'c', query.orgId);
    this.applyCreatedAtRange(qb, 'c', query);
    if (query.userId !== undefined) {
      qb.andWhere('c.createdById = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(c.name) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    this.applyKeysetCursor(qb, 'c', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<
      RawAdminRow & { placement_count: string | number | null }
    >();
    const rows: AdminCompositionRow[] = entities.map((c, i) => ({
      id: c.id,
      organizationId: c.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      name: c.name,
      status: c.status,
      placementCount: Number(raw[i]?.placement_count ?? 0),
      owner: ownerFromRaw(raw[i]),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  async listRecordings(
    query: AdminContentQueryDto,
  ): Promise<AdminContentPage<AdminRecordingRow>> {
    // The recordings table has no per-client owner column AND `designerUserId`
    // has no FK to users (a recording outlives its capturer), so there is no
    // User join here — `owner` is surfaced as the raw `designerUserId`. The
    // `userId` filter is matched against `designerUserId` (the closest analog).
    const qb = this.recordingRepo
      .createQueryBuilder('r')
      .innerJoin(Organization, 'o', 'o.id = r.organizationId')
      .select([
        'r.id',
        'r.name',
        'r.source',
        'r.status',
        'r.durationMs',
        'r.sizeBytes',
        'r.designerUserId',
        'r.organizationId',
        'r.createdAt',
      ])
      .addSelect('o.id', 'org_id')
      .addSelect('o.name', 'org_name')
      .orderBy('r.createdAt', 'DESC')
      .addOrderBy('r.id', 'DESC')
      .take(query.pageSize + 1);

    this.applyOrgFilter(qb, 'r', query.orgId);
    this.applyCreatedAtRange(qb, 'r', query);
    if (query.userId !== undefined) {
      qb.andWhere('r.designerUserId = :userId', { userId: query.userId });
    }
    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(r.name) LIKE :q ESCAPE '\\'", { q: likeContains(query.q) });
    }
    this.applyKeysetCursor(qb, 'r', query.cursor);

    const { entities, raw } = await qb.getRawAndEntities<RawAdminRow>();
    const rows: AdminRecordingRow[] = entities.map((r, i) => ({
      id: r.id,
      organizationId: r.organizationId,
      organizationName: raw[i]?.org_name ?? '',
      name: r.name,
      sourceType: r.source,
      status: r.status,
      durationSeconds:
        r.durationMs !== null ? Math.round(r.durationMs / 1000) : null,
      fileSize: r.sizeBytes,
      designerUserId: r.designerUserId,
      createdAt: r.createdAt.toISOString(),
    }));
    return this.paginate(rows, entities, query.pageSize);
  }

  // ------------------------------------------------------------
  // Single-item details (cross-org lookup by id, no org filter)
  // ------------------------------------------------------------

  async getDesign(id: string): Promise<AdminDesignDetail> {
    const design = await this.designRepo.findOne({ where: { id } });
    if (!design) {
      throw new NotFoundException('Design ' + id + ' not found');
    }
    const ctx = await this.resolveDetailContext(
      design.organizationId,
      design.createdById,
    );
    return {
      ...ctx,
      id: design.id,
      name: design.name,
      description: design.description,
      status: design.status,
      width: design.width,
      height: design.height,
      canvasData: design.canvasData,
      currentVersion: design.currentVersion,
      disabledAt: design.disabledAt ? design.disabledAt.toISOString() : null,
      disabledReason: design.disabledReason,
      createdAt: design.createdAt.toISOString(),
      updatedAt: design.updatedAt.toISOString(),
    };
  }

  async getComposition(id: string): Promise<AdminCompositionDetail> {
    const composition = await this.compositionRepo.findOne({ where: { id } });
    if (!composition) {
      throw new NotFoundException('Composition ' + id + ' not found');
    }
    const ctx = await this.resolveDetailContext(
      composition.organizationId,
      composition.createdById,
    );
    // Reuse the player resolver (org-scoped, no ownership filter) so the admin
    // viewer renders the EXACT same resolved tree a screen would — with media
    // URLs freshly signed. A resolve failure downgrades to `resolved: null`
    // rather than 500ing the whole detail (the raw placements still render the
    // metadata view).
    let resolved: ResolvedComposition | null = null;
    try {
      // DASHBOARD consumer (admin viewer): omit hlsManifestUrl — the admin
      // preview renders the progressive `url`, never an hls.js session.
      resolved = await this.compositions.resolveForPlayer(
        composition.organizationId,
        composition.id,
        { includeHls: false },
      );
    } catch (error: unknown) {
      this.logger.warn(
        'admin getComposition: resolveForPlayer failed for ' +
          id +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    return {
      ...ctx,
      id: composition.id,
      name: composition.name,
      description: composition.description,
      status: composition.status,
      canvasW: composition.canvasW,
      canvasH: composition.canvasH,
      backgroundColor: composition.backgroundColor,
      placements: composition.placements ?? [],
      audioTrack: composition.audioTrack ?? null,
      currentVersion: composition.currentVersion,
      isAuto: composition.isAuto,
      resolved,
      disabledAt: null,
      disabledReason: null,
      createdAt: composition.createdAt.toISOString(),
      updatedAt: composition.updatedAt.toISOString(),
    };
  }

  async getVideoWall(id: string): Promise<AdminVideoWallDetail> {
    const wall = await this.videoWallRepo.findOne({ where: { id } });
    if (!wall) {
      throw new NotFoundException('Video wall ' + id + ' not found');
    }
    const ctx = await this.resolveDetailContext(
      wall.organizationId,
      wall.createdById,
    );
    const tileCount = await this.videoWallTileRepo.count({
      where: { videoWallId: wall.id },
    });
    return {
      ...ctx,
      id: wall.id,
      name: wall.name,
      virtualW: wall.virtualW,
      virtualH: wall.virtualH,
      zones: Array.isArray(wall.zones) ? wall.zones : [],
      elements: Array.isArray(wall.elements) ? wall.elements : [],
      tileCount,
      createdAt: wall.createdAt.toISOString(),
      updatedAt: wall.updatedAt.toISOString(),
    };
  }

  /**
   * Grouped tile count per wall for the cross-org admin listing — one
   * `COUNT(*) GROUP BY video_wall_id` for a whole page, never N+1. Walls
   * with zero tiles are simply absent; callers default to 0.
   */
  private async countTilesForWalls(
    wallIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (wallIds.length === 0) return new Map();
    const rows = await this.videoWallTileRepo
      .createQueryBuilder('t')
      .select('t.video_wall_id', 'wallId')
      .addSelect('COUNT(*)', 'count')
      .where('t.video_wall_id IN (:...wallIds)', { wallIds: [...wallIds] })
      .groupBy('t.video_wall_id')
      .getRawMany<{ wallId: string; count: string }>();
    return new Map(rows.map((r) => [r.wallId, Number(r.count) || 0]));
  }

  async getPlaylist(id: string): Promise<AdminPlaylistDetail> {
    const playlist = await this.playlistRepo.findOne({ where: { id } });
    if (!playlist) {
      throw new NotFoundException('Playlist ' + id + ' not found');
    }
    const ctx = await this.resolveDetailContext(
      playlist.organizationId,
      playlist.createdByUserId,
    );
    // Ordered items with the referenced composition's name pre-joined so the
    // viewer can list "1. Welcome (10s)" without an N+1 follow-up per item.
    const itemRows = await this.playlistItemRepo
      .createQueryBuilder('pi')
      .leftJoin(Composition, 'c', 'c.id = pi.compositionId')
      .select([
        'pi.id',
        'pi.position',
        'pi.compositionId',
        'pi.durationSecondsOverride',
        'pi.transitionOverride',
        'pi.advance',
      ])
      .addSelect('c.name', 'composition_name')
      .where('pi.playlistId = :id', { id })
      .orderBy('pi.position', 'ASC')
      .getRawAndEntities<{ composition_name: string | null }>();

    const defaultItemDurationSeconds =
      playlist.defaults?.itemDurationSeconds ?? 0;
    const items: AdminPlaylistItemDetail[] = itemRows.entities.map((pi, i) => ({
      id: pi.id,
      position: pi.position,
      compositionId: pi.compositionId,
      compositionName: itemRows.raw[i]?.composition_name ?? null,
      durationSeconds:
        pi.durationSecondsOverride ?? defaultItemDurationSeconds,
      transitionOverride: pi.transitionOverride,
      advance: pi.advance,
    }));

    return {
      ...ctx,
      id: playlist.id,
      name: playlist.name,
      description: playlist.description,
      itemCount: playlist.itemCount,
      totalDurationSeconds: playlist.totalDurationSeconds,
      defaultItemDurationSeconds,
      items,
      createdAt: playlist.createdAt.toISOString(),
      updatedAt: playlist.updatedAt.toISOString(),
    };
  }

  async getScreen(id: string): Promise<AdminScreenDetail> {
    const screen = await this.screenRepo
      .createQueryBuilder('s')
      .leftJoin(
        Playlist,
        'pl',
        'pl.id = s.currentPlaylistId AND pl.organizationId = s.organizationId',
      )
      .where('s.id = :id', { id })
      .addSelect('pl.name', 'current_playlist_name')
      .getRawAndEntities<{ current_playlist_name: string | null }>();
    const entity = screen.entities[0];
    if (!entity) {
      throw new NotFoundException('Screen ' + id + ' not found');
    }
    const ctx = await this.resolveDetailContext(
      entity.organizationId,
      entity.createdByUserId,
    );
    return {
      ...ctx,
      id: entity.id,
      name: entity.name,
      slug: entity.slug,
      status: entity.status,
      orientation: entity.orientation,
      resolutionW: entity.resolutionW,
      resolutionH: entity.resolutionH,
      enabled: entity.enabled,
      paired: entity.tokenHash !== null,
      moderationDisabledAt: entity.moderationDisabledAt
        ? entity.moderationDisabledAt.toISOString()
        : null,
      moderationDisabledReason: entity.moderationDisabledReason,
      currentPlaylistId: entity.currentPlaylistId,
      currentPlaylistName: screen.raw[0]?.current_playlist_name ?? null,
      currentGroupId: entity.currentGroupId,
      emergencyOverrideUrl: entity.emergencyOverrideUrl,
      lastSeenAt: entity.lastSeenAt ? entity.lastSeenAt.toISOString() : null,
      tokenIssuedAt: entity.tokenIssuedAt
        ? entity.tokenIssuedAt.toISOString()
        : null,
      isSample: entity.isSample,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }

  async getMedia(id: string): Promise<AdminMediaDetail> {
    const asset = await this.mediaRepo.findOne({ where: { id } });
    if (!asset) {
      throw new NotFoundException('Media asset ' + id + ' not found');
    }
    const ctx = await this.resolveDetailContext(
      asset.organizationId,
      asset.uploadedByUserId,
    );
    // Freshly sign the playable/downloadable URL + thumbnail per request (the
    // bucket is private). `signMainAndThumbnail` throws if the main object key
    // cannot be signed — but EMBED/STREAM rows have a NULL storageKey, so we
    // fall back to the externalUrl for `url` and skip signing for those.
    let url = '';
    let thumbnailUrl: string | null = null;
    if (asset.storageKey && asset.storageKey.length > 0) {
      try {
        const signed = await this.mediaSigner.signMainAndThumbnail(asset);
        url = signed.url;
        thumbnailUrl = signed.thumbnailUrl;
      } catch (error: unknown) {
        this.logger.warn(
          'admin getMedia: sign failed for ' +
            id +
            ': ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    } else if (asset.externalUrl && asset.externalUrl.length > 0) {
      // EMBED/STREAM asset — its "URL" is the external resource, nothing to sign.
      url = asset.externalUrl;
      thumbnailUrl = await this.signStoredThumbnail(asset.thumbnailUrl);
    }
    return {
      ...ctx,
      id: asset.id,
      fileName: asset.fileName,
      originalName: asset.originalName,
      mediaType: asset.mediaType,
      mimeType: asset.mimeType,
      fileSize: asset.fileSize,
      status: asset.status,
      width: asset.width,
      height: asset.height,
      duration: asset.duration,
      url,
      thumbnailUrl,
      externalUrl: asset.externalUrl,
      disabledAt: asset.disabledAt ? asset.disabledAt.toISOString() : null,
      disabledReason: asset.disabledReason,
      createdAt: asset.createdAt.toISOString(),
      updatedAt: asset.updatedAt.toISOString(),
    };
  }

  async getRecording(id: string): Promise<AdminRecordingDetail> {
    const recording = await this.recordingRepo.findOne({ where: { id } });
    if (!recording) {
      throw new NotFoundException('Recording ' + id + ' not found');
    }
    const org = await this.orgRepo.findOne({
      where: { id: recording.organizationId },
      select: { id: true, name: true },
    });
    // Reuse the recordings service's playback-url logic (org-scoped) — only
    // available once the row is `ready`. `getPlaybackUrl` throws a 400 for a
    // non-ready row, so we gate on status and downgrade to null rather than
    // surface that here.
    let playbackUrl: string | null = null;
    if (recording.status === 'ready' && recording.storageKey) {
      try {
        const result = await this.recordings.getPlaybackUrl(
          recording.organizationId,
          recording.id,
        );
        playbackUrl = result.url;
      } catch (error: unknown) {
        this.logger.warn(
          'admin getRecording: playback url failed for ' +
            id +
            ': ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    return {
      id: recording.id,
      organizationId: recording.organizationId,
      organizationName: org?.name ?? '',
      name: recording.name,
      sourceType: recording.source,
      status: recording.status,
      transcodeStatus: recording.transcodeStatus,
      durationSeconds:
        recording.durationMs !== null
          ? Math.round(recording.durationMs / 1000)
          : null,
      fileSize: recording.sizeBytes,
      mimeType: recording.mimeType,
      designerUserId: recording.designerUserId,
      screenId: recording.screenId,
      startedAt: recording.startedAt.toISOString(),
      endedAt: recording.endedAt ? recording.endedAt.toISOString() : null,
      playbackUrl,
      createdAt: recording.createdAt.toISOString(),
      updatedAt: recording.updatedAt.toISOString(),
    };
  }

  // ------------------------------------------------------------
  // Per-account summary
  // ------------------------------------------------------------

  async getOrgSummary(orgId: string): Promise<AdminOrgSummaryWithCounts> {
    const org = await this.orgRepo.findOne({ where: { id: orgId } });
    if (!org) {
      throw new NotFoundException('Organization ' + orgId + ' not found');
    }
    // Seven cheap COUNT(*) queries (each hits an org-scoped index). Run in
    // parallel — they are independent reads.
    const [
      media,
      designs,
      compositions,
      videoWalls,
      playlists,
      screens,
      recordings,
    ] = await Promise.all([
      this.mediaRepo.count({ where: { organizationId: orgId } }),
      this.designRepo.count({ where: { organizationId: orgId } }),
      this.compositionRepo.count({ where: { organizationId: orgId } }),
      this.videoWallRepo.count({ where: { organizationId: orgId } }),
      this.playlistRepo.count({ where: { organizationId: orgId } }),
      this.screenRepo.count({ where: { organizationId: orgId } }),
      this.recordingRepo.count({ where: { organizationId: orgId } }),
    ]);
    const counts: AdminOrgContentCounts = {
      media,
      designs,
      compositions,
      videoWalls,
      playlists,
      screens,
      recordings,
    };
    const summary: AdminOrgSummary = toAdminOrgSummary(org);
    return { org: summary, counts };
  }

  // ------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------

  /**
   * Resolve the org name + owner summary for a detail payload from the
   * already-known org id + creator/uploader user id. One small lookup each
   * (both indexed PKs). A missing org row yields an empty name; a null/absent
   * owner id yields a null owner (pre-Phase-4 rows or the unclaimed screen
   * pool). Cross-org by design — the caller already located the row by bare id.
   */
  private async resolveDetailContext(
    orgId: string,
    ownerUserId: string | null,
  ): Promise<{
    organizationId: string;
    organizationName: string;
    owner: AdminUserSummary | null;
  }> {
    const [org, owner] = await Promise.all([
      this.orgRepo.findOne({
        where: { id: orgId },
        select: { id: true, name: true },
      }),
      ownerUserId
        ? this.userRepo.findOne({
            where: { id: ownerUserId },
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
            },
          })
        : Promise.resolve(null),
    ]);
    return {
      organizationId: orgId,
      organizationName: org?.name ?? '',
      owner: owner
        ? {
            id: owner.id,
            email: owner.email,
            firstName: owner.firstName,
            lastName: owner.lastName,
          }
        : null,
    };
  }

  private applyOrgFilter<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    orgId: string | undefined,
  ): void {
    if (orgId !== undefined) {
      qb.andWhere(alias + '.organizationId = :orgId', { orgId });
    }
  }

  /**
   * Optional createdAt range filter (Workstream E admin console). Both
   * bounds are plain AND conjunctions on the keyset sort column, so the
   * cursor's strict `createdAt <` predicate composes with them safely —
   * a bounded window pages exactly like the unbounded listing.
   */
  private applyCreatedAtRange<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    query: Pick<AdminContentQueryDto, 'dateFrom' | 'dateTo'>,
  ): void {
    if (query.dateFrom !== undefined && query.dateFrom.length > 0) {
      qb.andWhere(alias + '.createdAt >= :dateFrom', {
        dateFrom: query.dateFrom,
      });
    }
    if (query.dateTo !== undefined && query.dateTo.length > 0) {
      qb.andWhere(alias + '.createdAt < :dateTo', { dateTo: query.dateTo });
    }
  }

  private applyKeysetCursor<T extends ObjectLiteral>(
    qb: SelectQueryBuilder<T>,
    alias: string,
    cursor: string | undefined,
  ): void {
    if (cursor !== undefined && cursor.length > 0) {
      const c = decodeCursor(cursor);
      qb.andWhere(
        '(' + alias + '.createdAt < :cCreatedAt OR (' +
          alias + '.createdAt = :cCreatedAt AND ' + alias + '.id < :cId))',
        { cCreatedAt: c.createdAt, cId: c.id },
      );
    }
  }

  private paginate<TRow, TEntity extends { id: string; createdAt: Date }>(
    rows: TRow[],
    entities: TEntity[],
    pageSize: number,
  ): AdminContentPage<TRow> {
    const hasMore = entities.length > pageSize;
    const trimmed = hasMore ? rows.slice(0, pageSize) : rows;
    const trimmedEntities = hasMore ? entities.slice(0, pageSize) : entities;
    let nextCursor: string | null = null;
    if (hasMore && trimmedEntities.length > 0) {
      const last = trimmedEntities[trimmedEntities.length - 1];
      nextCursor = encodeCursor({
        createdAt: last.createdAt.toISOString(),
        id: last.id,
      });
    }
    return { data: trimmed, nextCursor, hasMore, pageSize };
  }
}
