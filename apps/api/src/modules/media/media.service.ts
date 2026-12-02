import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  forwardRef,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,

  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../config/app.config';
import type { MediaUploadGrant } from './entities/media-upload-grant.entity';
import { isUUID } from 'class-validator';
import type { Queue } from 'bullmq';
import { createHash, randomUUID } from 'crypto';
import { In, IsNull, QueryFailedError, Repository, type EntityManager } from 'typeorm';
import {
  BROWSER_NATIVE_STREAM_PROTOCOLS,
  ImportSource,
  MEDIA_SORT_FIELDS,
  MediaAssetStatus,
  MediaType,
  MEDIA_ERROR_CODES,
  MAX_DIRECT_UPLOAD_BYTES,
  StreamAuthType,
  StreamProtocol,
  SortOrder,
  detectEmbed,
  type MediaSortField,
  type OptimizedImageVariants,
  type StorageUsage,
  type MediaUploadStatus,
} from '@vewport/shared-types';
import { OrganizationsService, effectiveLimitsFor } from '../organizations/organizations.service';
import { StorageUsageService } from '../../common/storage-usage/storage-usage.service';
import {
  MEDIA_QUEUE,
  mediaProcessJobId,
  type MediaJobData,
} from '../../workers/media.constants';
import {
  OFFICE_CONVERT_QUEUE,
  type OfficeConvertJobData,
  type OfficeConvertSourceKind,
} from '../../workers/office-convert.constants';
import { MEDIA_STORAGE } from '../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../workers/storage/media-storage.interface';
import { SecretCipher } from '../../common/crypto/secret-cipher.service';
import { likeContains } from '../../common/util/like-escape';
import { isUniqueViolation } from '../../common/db/db-errors';
import { isPublicUrl } from '../widgets/util/is-public-url';
import { assertHostResolvesPublic } from '../../common/net/assert-host-resolves-public';
import { readCappedBytes, safeFetch } from '../../common/net/safe-fetch';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  type KeysetValue,
} from '../../common/pagination/keyset';
import {
  MAX_SUFFIX_ATTEMPTS,
  saveWithFileNameSuffix,
  suffixFileName,
} from './media-naming';
import { MediaAsset } from './entities/media-asset.entity';
import { MediaContent } from './entities/media-content.entity';
import { MediaCleanupJob } from './entities/media-cleanup-job.entity';
import { MediaFolder } from './entities/media-folder.entity';
import { enqueueMediaCleanupJob } from './enqueue-media-cleanup-job';
import { enqueueProtectedMediaProcessing } from './enqueue-media-processing';
import { StreamConnection } from './entities/stream-connection.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { CdnPurgeService } from './cdn-purge.service';
import { detectFontFormat } from './font-magic';
import { CreateEmbedDto } from './dto/create-embed.dto';
import { CreateStreamDto } from './dto/create-stream.dto';
import { ListMediaQueryDto } from './dto/list-media-query.dto';
import { PresignedUploadDto } from './dto/presigned-upload.dto';
import { UpdateMediaDto } from './dto/update-media.dto';
import { UpdateStreamDto } from './dto/update-stream.dto';
import { SoftwareRightsService } from '../../common/limits/software-rights.service';

/**
 * Per-client ownership context. Plumbed into the read/mutate methods
 * to enforce that a logged-in user only sees and modifies media they
 * uploaded. `isSuperAdmin: true` disables the filter (regulatory access).
 *
 * Optional on every method so internal callers (workers, the
 * notification evaluator that needs org-aggregate stats) keep the
 * pre-Phase-4 unfiltered behaviour without having to fabricate a
 * synthetic user identity.
 */
export interface MediaOwnershipScope {
  userId: string;
  isSuperAdmin: boolean;
}

export interface MediaListPage {
  data: MediaAsset[];
  nextCursor: string | null;
  hasMore: boolean;
  pageSize: number;
}

export interface CreateMediaResult {
  asset: MediaAsset;
  duplicate: boolean;
}

export interface CreatePresignedUploadResult {
  asset: MediaAsset;
  uploadUrl: string;
  expiresAt: Date;
}

interface ProtectedUploadPlan {
  id: string;
  key: string;
  sourceKey: string;
  bytes: number;
  chargedBytes: number;
  mimeType: string;
}

interface VerifiedUploadCopy { sha256: string; contentLength: number }
export interface ProtectedUploadAdoptionResult { saved: MediaAsset; blob: MediaContent; blobIsNew: boolean }
const ACTIVE_UPLOAD_COPY_KINDS: MediaCleanupJob['sourceKind'][] = ['upload-adoption', 'upload-verified'];

const MEDIA_SORT_COLUMNS: Record<MediaSortField, string> = {
  name: 'm.fileName',
  type: 'm.mediaType',
  size: 'm.fileSize',
  createdAt: 'm.createdAt',
  updatedAt: 'm.updatedAt',
};

const IMAGE_MIME_ALLOWLIST = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

const VIDEO_MIME_ALLOWLIST = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

// Audio is a first-class media type — the playback pipeline (composition
// background audio → hidden looped <audio>) already exists; this allowlist
// is the last gate that had rejected the UPLOAD. Browsers/multer report audio
// MIME inconsistently (audio/mpeg vs the non-standard audio/mp3), so both are
// listed, plus the x-prefixed WAV/M4A variants some agents emit.
const AUDIO_MIME_ALLOWLIST = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/aac',
  'audio/mp4',
  'audio/x-m4a',
  'audio/webm',
]);

// Trusted audio file extensions used for the ext-fallback branch of
// resolveMediaType: when a browser/multer hands us an ambiguous MIME
// (application/octet-stream, or an empty string) but the filename carries a
// known audio extension, we still accept it AS audio. Genuinely unknown types
// (no audio extension) keep 400ing. `weba` is the audio-only WebM extension —
// bare `.webm` stays out of this set so it can't shadow a real video upload.
const AUDIO_EXT_ALLOWLIST = new Set([
  'mp3',
  'wav',
  'ogg',
  'oga',
  'aac',
  'm4a',
  'weba',
]);

// ── Font uploads (ADR 179) ──
// Org brand fonts are FONT-type media reusing the content-addressed blob model.
// Canonical MIMEs we STORE/SERVE (drive the media-gateway Content-Type, which
// the FontFace fetch reads). The non-standard/legacy variants below are
// canonicalised onto these by normalizeUploadMime.
const FONT_EXT_TO_MIME: Record<string, string> = {
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

// Trusted font extensions for the resolveMediaType ext-fallback (an ambiguous
// application/octet-stream / empty MIME carrying one of these is accepted AS a
// font) and for the FontsService add-font guard.
const FONT_EXT_ALLOWLIST = new Set(Object.keys(FONT_EXT_TO_MIME));

// Legacy / non-standard font MIMEs browsers + tooling still emit, mapped to the
// canonical `font/*` MIME. normalizeUploadMime substitutes these so the stored
// blob (and gateway Content-Type) is always a spec `font/*` type — otherwise a
// CORS FontFace fetch of `application/x-font-ttf` may be refused by strict UAs.
const FONT_MIME_CANON: Record<string, string> = {
  'application/font-woff': 'font/woff',
  'application/x-font-woff': 'font/woff',
  'application/font-woff2': 'font/woff2',
  'application/x-font-ttf': 'font/ttf',
  'application/x-font-truetype': 'font/ttf',
  'font/truetype': 'font/ttf',
  'application/x-font-otf': 'font/otf',
  'application/x-font-opentype': 'font/otf',
  'application/vnd.ms-opentype': 'font/otf',
  'application/font-sfnt': 'font/otf',
  'font/sfnt': 'font/otf',
  'font/opentype': 'font/otf',
};

// Every MIME resolveMediaType accepts AS a font: the canonical set plus every
// legacy alias canonicalised above.
const FONT_MIME_ALLOWLIST = new Set<string>([
  ...Object.values(FONT_EXT_TO_MIME),
  ...Object.keys(FONT_MIME_CANON),
]);

// MIME values treated as "the browser/tool didn't really tell us" — the only
// case in which resolveMediaType consults the filename extension. Anything
// outside this set with an unrecognised MIME is still rejected outright.
const AMBIGUOUS_UPLOAD_MIME = new Set(['application/octet-stream', '']);

/**
 * Lowercased file extension (without the dot), or an empty string when the
 * name carries none. Used by the resolveMediaType ext-fallback — a pure,
 * MIME-independent read of the trailing extension.
 */
function uploadExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    return name.slice(dot + 1).toLowerCase();
  }
  return '';
}

// Canonical audio MIME per trusted extension — the type we STORE/SERVE when the
// ext-fallback accepted an audio upload the browser mislabelled. Keys are the
// AUDIO_EXT_ALLOWLIST members.
const AUDIO_EXT_TO_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  weba: 'audio/webm',
};

/**
 * The MIME we persist + serve for an upload. When the declared MIME is
 * ambiguous (application/octet-stream / empty) but the filename carries a
 * trusted audio extension, we substitute the canonical audio MIME so the
 * stored blob record — and therefore the media-gateway Content-Type — makes a
 * native `<audio>` element play, instead of leaving it as octet-stream. All
 * other cases pass the declared MIME through unchanged.
 */
export function normalizeUploadMime(mime: string, fileName?: string): string {
  // A legacy/non-standard font MIME (application/x-font-ttf, …) is canonicalised
  // to its spec `font/*` type regardless of extension — the bytes are what they
  // are, and a strict UA's CORS FontFace fetch wants the real font MIME.
  if (FONT_MIME_CANON[mime]) return FONT_MIME_CANON[mime];
  if (!AMBIGUOUS_UPLOAD_MIME.has(mime)) return mime;
  const ext = fileName ? uploadExtension(fileName) : '';
  // Ambiguous MIME (octet-stream / empty) + a trusted extension → the canonical
  // font MIME first, else the canonical audio MIME (existing W4b behaviour).
  return FONT_EXT_TO_MIME[ext] ?? AUDIO_EXT_TO_MIME[ext] ?? mime;
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    @InjectRepository(StreamConnection)
    private readonly streamConnectionRepo: Repository<StreamConnection>,
    @InjectQueue(MEDIA_QUEUE)
    private readonly mediaQueue: Queue<MediaJobData>,
    @InjectQueue(OFFICE_CONVERT_QUEUE)
    private readonly officeQueue: Queue<OfficeConvertJobData>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    @Inject(forwardRef(() => OrganizationsService))
    private readonly organizations: OrganizationsService,
    private readonly cdnPurge: CdnPurgeService,
    private readonly secretCipher: SecretCipher,
    private readonly storageUsage: StorageUsageService,
    // Content-addressed storage blob layer (RFC §5.3). Appended LAST so the
    // existing hand-rolled `new MediaService(...)` unit tests keep their
    // positional argument order; they pass a fake (or undefined) for the paths
    // they exercise. Nullable-safe: the find-or-create-blob helper guards it.
    @InjectRepository(MediaContent)
    private readonly mediaContentRepo: Repository<MediaContent>,
    // Folders layer (RFC §6.2 / §9 — Phase 2). Appended after the blob repo for
    // the same positional-arg reason: existing hand-rolled specs construct
    // MediaService without it and never hit the move() path that uses it.
    @InjectRepository(MediaFolder)
    private readonly mediaFolderRepo: Repository<MediaFolder>,
    private readonly config: ConfigService<EnvConfig, true>,
    @Optional() @Inject(SoftwareRightsService) private readonly softwareRights?: SoftwareRightsService,
  
  ) {}

  /**
   * Deterministic BullMQ job id for the media `process` pipeline
   * (docs/PERFORMANCE_PLAN.md Phase 4.3 — queue-level dedup so the same asset
   * can never transcode twice concurrently). Keyed by the BLOB when the asset
   * is blob-backed — derived artifacts are authored once per blob, so one
   * in-flight job per blob is the correct unit — else by the entry id
   * (contentless legacy rows). Upload and reprocess paths MUST derive the
   * SAME id for the same asset or the dedup key splits; every enqueue site
   * below goes through this helper.
   *
   * NO COLON in the id: BullMQ rejects custom jobIds containing `:` (unless
   * they split into exactly 3 parts — legacy repeatable-job compat). The
   * original `process:<id>` format made every enqueue throw, which the
   * upload path's best-effort catch swallowed into a warn — new uploads
   * were never processed (2026-07-21..08-03).
   */
  private processJobId(blobOrMediaId: string): string {
    return mediaProcessJobId(blobOrMediaId);
  }

  // ---- Reads ----

  async findAll(
    orgId: string,
    query: ListMediaQueryDto,
    ownership?: MediaOwnershipScope,
  ): Promise<MediaListPage> {
    const sortBy = query.sortBy ?? 'createdAt';
    const sortOrder = query.sortOrder ?? SortOrder.DESC;
    const sortColumn = MEDIA_SORT_COLUMNS[sortBy];
    if (!sortColumn) {
      throw new BadRequestException('Unsupported media sort field');
    }
    const qb = this.mediaRepo
      .createQueryBuilder('m')
      .where('m.organizationId = :orgId', { orgId })
      .orderBy(sortColumn, sortOrder)
      .addOrderBy('m.id', sortOrder)
      .take(query.pageSize + 1);

    // Per-client ownership: a logged-in user sees only media they
    // uploaded. SUPER_ADMIN bypasses for regulatory access. When
    // ownership is omitted (internal/system callers — workers,
    // notification evaluator), no filter is applied.
    if (ownership && !ownership.isSuperAdmin) {
      qb.andWhere('m.uploadedByUserId = :uploaderId', {
        uploaderId: ownership.userId,
      });
    }

    if (query.mediaType !== undefined) {
      qb.andWhere('m.mediaType = :mediaType', { mediaType: query.mediaType });
    }

    // Folder scope (RFC §9). ABSENT ⇒ all of the org (no folder predicate —
    // the legacy unscoped listing). The "root" sentinel (or an empty string)
    // ⇒ root entries only (folderId IS NULL). Any other value is treated as a
    // folder id and matched exactly. We do NOT validate folder ownership here:
    // a foreign / non-existent id simply yields zero org-scoped rows (the
    // organizationId predicate already isolates the tenant).
    if (query.folderId !== undefined) {
      if (query.folderId === '' || query.folderId === 'root') {
        qb.andWhere('m.folderId IS NULL');
      } else {
        // Reject a non-UUID here with a 400 rather than letting it reach the
        // uuid column and surface as a Postgres 22P02 → 500 (which also leaks a
        // driver error). `folderId` is a raw query string, not a validated DTO
        // field, so this is the enforcement point.
        if (!isUUID(query.folderId)) {
          throw new BadRequestException('folderId must be a UUID or "root"');
        }
        qb.andWhere('m.folderId = :folderId', { folderId: query.folderId });
      }
    }

    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(m.fileName) LIKE :q ESCAPE '\\'", {
        q: likeContains(query.q),
      });
    }

    if (query.tags !== undefined && query.tags.length > 0) {
      // Postgres array contains operator — requires ALL listed tags.
      qb.andWhere('m.tags @> :tags::text[]', { tags: query.tags });
    }

    if (query.cursor !== undefined && query.cursor.length > 0) {
      const cursor = decodeKeysetCursor(
        query.cursor,
        MEDIA_SORT_FIELDS,
        'createdAt',
        SortOrder.DESC,
      );
      if (cursor.sortBy !== sortBy || cursor.sortOrder !== sortOrder) {
        throw new BadRequestException('Pagination cursor does not match sort');
      }
      const comparison = sortOrder === SortOrder.ASC ? '>' : '<';
      qb.andWhere(
        `(${sortColumn} ${comparison} :cValue OR (${sortColumn} = :cValue AND m.id ${comparison} :cId))`,
        { cValue: cursor.value, cId: cursor.id },
      );
    }

    const rows = await qb.getMany();
    const hasMore = rows.length > query.pageSize;
    const data = hasMore ? rows.slice(0, query.pageSize) : rows;
    let nextCursor: string | null = null;
    if (hasMore && data.length > 0) {
      const last = data[data.length - 1];
      nextCursor = encodeKeysetCursor({
        sortBy,
        sortOrder,
        value: mediaSortValue(last, sortBy),
        id: last.id,
      });
    }
    return { data, nextCursor, hasMore, pageSize: query.pageSize };
  }

  async findOne(
    orgId: string,
    id: string,
    ownership?: MediaOwnershipScope,
  ): Promise<MediaAsset> {
    const where =
      ownership && !ownership.isSuperAdmin
        ? { id, organizationId: orgId, uploadedByUserId: ownership.userId }
        : { id, organizationId: orgId };
    const asset = await this.mediaRepo.findOne({ where });
    if (!asset) {
      // 404 (not 403) when the user can't see a foreign asset: leaking
      // "this id exists but you can't have it" is a tenant-mapping
      // signal we don't want to give away.
      throw new NotFoundException('Media asset ' + id + ' not found in this organization');
    }
    return asset;
  }

  /**
   * P1 — look up the asset previously imported from a given external source
   * (`(org, importSource, importRef)`), or null. Used by the Canva bridge to
   * report whether an import is a first import or an update, and reusable by
   * any future import source.
   */
  async findByImportRef(
    orgId: string,
    importSource: ImportSource,
    importRef: string,
  ): Promise<MediaAsset | null> {
    return this.mediaRepo.findOne({
      where: { organizationId: orgId, importSource, importRef },
    });
  }

  async getUsage(orgId: string, manager?: EntityManager): Promise<StorageUsage> {
    const org = manager
      ? await manager.getRepository(Organization).findOne({ where: { id: orgId } })
      : await this.organizations.findById(orgId);
    if (!org) throw new NotFoundException('Workspace not found');
    const limits = effectiveLimitsFor(org, this.softwareRights);
    // Committed footprint plus pending direct-upload holds and structural bytes of
    // designs/compositions/playlists/video-walls and recorded bytes. Media
    // referenced by a design is counted once (under `media`), never twice.
    const breakdown = await this.storageUsage.breakdown(orgId, manager);
    const usedBytes =
      breakdown.media +
      breakdown.designs +
      breakdown.compositions +
      breakdown.playlists +
      breakdown.videoWalls +
      breakdown.recordings;
    const limitBytes =
      limits.maxStorage >= Number.MAX_SAFE_INTEGER / (1024 * 1024)
        ? Number.MAX_SAFE_INTEGER
        : limits.maxStorage * 1024 * 1024;
    if (!Number.isSafeInteger(usedBytes) || usedBytes < 0 || !Number.isSafeInteger(limitBytes) || limitBytes < 0) {
      throw new ServiceUnavailableException('Workspace storage usage is unavailable');
    }
    const percentUsed =
      limitBytes <= 0
        ? 100
        : Math.min(100, Math.round((usedBytes / limitBytes) * 100));
    return { usedBytes, limitBytes, percentUsed, breakdown };
  }

  // ---- Writes ----

  // Note: uploadedByUserId is now NOT NULL on MediaAsset (Phase 4a /
  // migration 1716800000000). Callers must always supply the creating
  // user id; the previous `string | null` allowance is gone.
  async create(
    orgId: string,
    uploadedByUserId: string,
    file: Express.Multer.File,
    tags?: string[],
    // ADR 179 — set ONLY on the org-font add path (FontsService). When present
    // the created FONT row records this operator-chosen CSS/display family name
    // (`media_assets.font_family`); it is null for every non-font upload.
    fontFamily?: string,
  ): Promise<CreateMediaResult> {
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    const mediaType = this.resolveMediaType(file.mimetype, file.originalname);
    // Persist/serve the canonical audio/font MIME when the browser mislabelled
    // the file (octet-stream ext-fallback, or a legacy font alias) — otherwise
    // the gateway serves the wrong Content-Type and it will not play / load.
    const storedMime = normalizeUploadMime(file.mimetype, file.originalname);

    // Fonts are a parsed binary attack surface we do NOT transcode: gate on the
    // container signature synchronously (we have the buffer here) so a mislabelled
    // or hostile payload is rejected 400 at upload rather than stored. The async
    // worker re-checks the presigned-upload path (no buffer at create time).
    if (mediaType === MediaType.FONT) {
      const detected = detectFontFormat(file.buffer);
      if (!detected) {
        throw new BadRequestException({
          code: MEDIA_ERROR_CODES.MEDIA_INVALID_FONT,
          message:
            'File "' + file.originalname +
            '" is not a valid font container (expected woff2/woff/ttf/otf bytes)',
          details: { mimeType: storedMime },
        });
      }
    }

    // No per-file size cap — there are no tool limits; the org storage quota
    // (which now counts structural design bytes too) is the only gate.
    // Storage quota enforcement — inline, not a guard (we need the request body
    // to be parsed first, and we want a structured error payload). See DECISIONS #72.
    const usage = await this.getUsage(orgId);
    if (usage.usedBytes + file.size > usage.limitBytes) {
      this.logger.warn(
        'Org ' + orgId + ' blocked at quota (' + usage.usedBytes + '/' + usage.limitBytes +
          ' + ' + file.size + ' requested)',
      );
      throw new ForbiddenException({
        code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED,
        message: 'Organization storage quota exceeded',
        details: {
          usedBytes: usage.usedBytes,
          limitBytes: usage.limitBytes,
          requestedBytes: file.size,
        },
      });
    }

    const checksum = createHash('sha256').update(file.buffer).digest('hex');

    // Content-addressed storage: find-or-create the blob for these exact bytes.
    // An existing blob = the soft-link (no new object, no re-encode). A NEW blob
    // puts the object once + enqueues processing. `created` tells us whether to
    // enqueue + whether the bytes are net-new for the file-entry's storage key.
    const ext = this.extFromFilename(file.originalname, file.mimetype);
    const { content, created, objectUrl } = await this.findOrCreateBlob({
      orgId,
      checksum,
      mediaType,
      buffer: file.buffer,
      mimeType: storedMime,
      fileSize: file.size,
      buildStorageKey: (id) => 'org/' + orgId + '/media/' + id + (ext ? '.' + ext : ''),
    });

    // Create the file-entry linked to the blob, denormalizing the blob's
    // byte-derived fields onto it so the signer/player/DTO read path is
    // unchanged. Name collisions inside the (org, folder=root) namespace
    // auto-suffix deterministically.
    const saved = await this.createEntryForBlob({
      orgId,
      uploadedByUserId,
      content,
      desiredFileName: sanitizeFileName(file.originalname),
      originalName: file.originalname,
      mediaType,
      tags: tags ?? [],
      objectUrl,
    });

    // ADR 179 — record the operator-chosen font family on the FONT row (org-
    // scoped update; the column is null for every other media type). Done after
    // the entry save so the suffix-retry loop owns the insert; a trivial extra
    // UPDATE only on the rare font path.
    if (mediaType === MediaType.FONT && typeof fontFamily === 'string' && fontFamily.length > 0) {
      saved.fontFamily = fontFamily;
      await this.mediaRepo.update(
        { id: saved.id, organizationId: orgId },
        { fontFamily },
      );
    }

    // Enqueue processing ONLY for a freshly-stored blob — a reused blob already
    // has (or is having) its thumbnail/ladder/variants authored.
    if (created) {
      try {
        await this.mediaQueue.add(
          'process',
          {
            mediaId: saved.id,
            organizationId: orgId,
            mimeType: content.mimeType,
            storageKey: content.storageKey,
            contentId: content.id,
          } satisfies MediaJobData,
          { jobId: this.processJobId(content.id) },
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to enqueue media-process job for ' + saved.id + ': ' + err.message,
        );
      }
    }

    this.logger.log(
      'Created media ' + saved.id + ' (' + saved.mimeType + ', ' + String(saved.fileSize) +
        'B, blob ' + content.id + (created ? ' new' : ' reused') + ') in org ' + orgId,
    );
    // `duplicate` retains its public contract: true ⇒ these exact bytes already
    // existed in the org. With the blob layer that is exactly "the blob was
    // reused" — the caller still gets a usable (new) file-entry, but the bytes
    // were deduped.
    return { asset: saved, duplicate: !created };
  }

  /**
   * Create an EMBED media asset from an external URL (YouTube / Vimeo /
   * generic webpage). The asset is framed by a sandboxed iframe at render
   * time — no bytes are stored, so there is NO bucket object, NO checksum,
   * NO quota charge, and crucially NO media-worker job (the worker would
   * have nothing to process). The URL is validated via the renderer's
   * shared `detectEmbed` so the saved provider matches exactly what the
   * player will frame.
   *
   * Tenant + per-client ownership mirror `create()`: the asset is owned by
   * its creating user inside the org.
   */
  async createEmbed(
    orgId: string,
    uploadedByUserId: string,
    dto: CreateEmbedDto,
  ): Promise<MediaAsset> {
    const detected = detectEmbed(dto.url);
    if (!detected) {
      throw new BadRequestException({
        code: MEDIA_ERROR_CODES.MEDIA_INVALID_MIME,
        message: 'URL "' + dto.url + '" is not a valid http(s) embed URL',
        details: { url: dto.url },
      });
    }

    const name =
      dto.name && dto.name.trim().length > 0
        ? dto.name.trim()
        : embedDisplayName(dto.url);

    const entity = this.mediaRepo.create({
      id: randomUUID(),
      organizationId: orgId,
      fileName: name,
      originalName: dto.url,
      mediaType: MediaType.EMBED,
      // text/html is the closest honest MIME for an iframe-framed page; it
      // also keeps any consumer that branches on `mimeType.startsWith('image/'|'video/')`
      // from mistaking an embed for a raster/video object.
      mimeType: 'text/html',
      fileSize: 0,
      width: null,
      height: null,
      duration: null,
      // The library card / preview reads `url`; surface the external URL so
      // a thumbnail-less embed still has a usable src. The response DTO also
      // maps `url` → externalUrl for embed assets (no signing — it is not a
      // bucket object).
      url: dto.url,
      thumbnailUrl: null,
      // No bucket object, no bytes to hash.
      storageKey: null,
      checksumSha256: null,
      externalUrl: dto.url,
      embedProvider: detected.provider,
      // P1b — periodic iframe-reload cadence for Slides / Power BI dashboards.
      embedRefreshSeconds: dto.refreshSeconds ?? null,
      tags: dto.tags ?? [],
      // Embeds are immediately playable — nothing to transcode/optimize.
      status: MediaAssetStatus.READY,
      uploadedByUserId,
    });

    const saved = await this.saveEntryWithFileNameSuffix(entity, 'createEmbed');

    // Deliberately NO `this.mediaQueue.add(...)`: an embed has no object for
    // the media worker to thumbnail / transcode / optimize. This is the gate
    // the task requires (mediaType === EMBED → skip enqueue).

    this.logger.log(
      'Created embed media ' + saved.id + ' (' + detected.provider +
        ') in org ' + orgId + ' by user ' + uploadedByUserId,
    );
    return saved;
  }

  /**
   * P1b — ingest a `.pptx` / `.ppt` / `.odp` / `.pdf` upload as a DOCUMENT
   * source asset and enqueue an office-convert job. The (dark) worker renders
   * it to per-page IMAGE media + a Playlist of single-image Compositions and
   * flips this row to READY + links `derivedPlaylistId`. Until a converter is
   * online (or in an env without LibreOffice/poppler) the row stays
   * PROCESSING — the same posture as a queued screen recording.
   *
   * Tenant + per-client ownership + quota mirror `create()`. A byte-identical
   * re-upload returns the existing source idempotently.
   */
  async createOfficeDocument(
    orgId: string,
    uploadedByUserId: string,
    file: Express.Multer.File,
  ): Promise<{ asset: MediaAsset; duplicate: boolean }> {
    if (!file) {
      throw new BadRequestException('No file provided');
    }
    const kind = officeKindFromUpload(file.mimetype, file.originalname);
    if (!kind) {
      throw new BadRequestException({
        code: MEDIA_ERROR_CODES.MEDIA_INVALID_MIME,
        message:
          'Only PowerPoint (.pptx/.ppt), OpenDocument (.odp) or PDF (.pdf) files can be imported as a slide deck',
        details: { mimeType: file.mimetype, fileName: file.originalname },
      });
    }

    await this.assertStorageQuota(orgId, file.size);

    const checksum = createHash('sha256').update(file.buffer).digest('hex');
    const ext = kind === 'pdf' ? 'pdf' : 'pptx';

    // Office sources are content-addressed like every other upload: find-or-
    // create one blob for the bytes, then create a DOCUMENT file-entry linked to
    // it. The office-convert worker reads the source from the blob's storageKey.
    const { content, created, objectUrl } = await this.findOrCreateBlob({
      orgId,
      checksum,
      mediaType: MediaType.DOCUMENT,
      buffer: file.buffer,
      mimeType: file.mimetype,
      fileSize: file.size,
      buildStorageKey: (id) => 'org/' + orgId + '/office/' + id + '/source.' + ext,
    });

    const deckName = deckDisplayName(file.originalname);
    const saved = await this.createEntryForBlob({
      orgId,
      uploadedByUserId,
      content,
      desiredFileName: sanitizeFileName(file.originalname),
      originalName: file.originalname,
      mediaType: MediaType.DOCUMENT,
      tags: [],
      objectUrl,
    });
    // A reused blob's bytes already exist, but a DOCUMENT source still needs a
    // fresh conversion job per file-entry (the derived per-page playlist is
    // per-entry, not per-blob). Force the entry back to PROCESSING — the worker
    // flips it to READY when the deck is rendered (or FAILED on a bad deck).
    if (saved.status !== MediaAssetStatus.PROCESSING) {
      saved.status = MediaAssetStatus.PROCESSING;
      await this.mediaRepo.save(saved).catch(() => undefined);
    }
    void created;

    try {
      await this.officeQueue.add('convert', {
        mediaId: saved.id,
        organizationId: orgId,
        uploadedByUserId,
        storageKey: content.storageKey,
        sourceKind: kind,
        deckName,
      } satisfies OfficeConvertJobData);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to enqueue office-convert job for ' + saved.id + ': ' + err.message,
      );
    }

    this.logger.log(
      'Created office source ' + saved.id + ' (' + kind + ', "' + deckName +
        '") in org ' + orgId + ' — conversion queued',
    );
    return { asset: saved, duplicate: false };
  }

  /**
   * P1a — import an external asset (a Canva export URL) into the media library
   * by DOWNLOADING its bytes, storing them, and creating (or, on re-import,
   * overwriting) a media row keyed by `(org, importSource, importRef)`. Used by
   * the Canva bridge: re-importing the same design updates the existing asset in
   * place (stable storage key, refreshed bytes), so a design woven into a
   * composition shows the new version without re-placing it.
   *
   * Tenant + per-client ownership mirror `create()`. Quota is charged on the
   * downloaded byte size.
   */
  /**
   * P3 — import a public image/PDF URL as a media asset via the agent API
   * (`POST /v1/media/from-url`). Stamps the EXTERNAL import source + a SHA-1 of
   * the URL as `importRef` so re-importing the same URL upserts in place rather
   * than flooding the library. Delegates to {@link importFromUrl} (SSRF-guarded
   * download, quota-charged). Tenant + per-client ownership via the delegate.
   */
  async importFromExternalUrl(
    orgId: string,
    uploadedByUserId: string,
    params: { url: string; name?: string },
  ): Promise<MediaAsset> {
    const importRef = createHash('sha1').update(params.url).digest('hex');
    let derived = 'Imported image';
    try {
      const last = new URL(params.url).pathname.split('/').filter(Boolean).pop();
      if (last && last.length > 0) derived = decodeURIComponent(last).slice(0, 200);
    } catch {
      // keep the default name on an unparseable URL (importFromUrl re-validates)
    }
    const name = params.name && params.name.trim().length > 0
      ? params.name.trim().slice(0, 200)
      : derived;
    return this.importFromUrl(orgId, uploadedByUserId, {
      url: params.url,
      name,
      importSource: ImportSource.EXTERNAL,
      importRef,
    });
  }

  async importFromUrl(
    orgId: string,
    uploadedByUserId: string,
    params: {
      url: string;
      name: string;
      importSource: ImportSource;
      importRef: string;
      mimeType?: string;
    },
  ): Promise<MediaAsset> {
    const { buffer, contentType } = await downloadRemoteAsset(params.url);
    return this.persistImportedBytes(
      orgId,
      uploadedByUserId,
      buffer,
      params.mimeType ?? contentType ?? 'image/png',
      params,
    );
  }

  /**
   * Shared persist path for URL imports: dedup by
   * (org, importSource, importRef), charge net-new quota, store the bytes, and
   * enqueue the standard image pipeline. The bytes are already in hand.
   */
  private async persistImportedBytes(
    orgId: string,
    uploadedByUserId: string,
    buffer: Buffer,
    mime: string,
    params: { name: string; importSource: ImportSource; importRef: string },
  ): Promise<MediaAsset> {
    const mediaType =
      mime === 'application/pdf' ? MediaType.DOCUMENT : MediaType.IMAGE;

    const existing = await this.mediaRepo.findOne({
      where: {
        organizationId: orgId,
        importSource: params.importSource,
        importRef: params.importRef,
      },
    });

    if (existing?.contentId) {
      const prior = await this.mediaContentRepo.findOne({ where: { id: existing.contentId, organizationId: orgId } });
      if (prior?.isImmutable) throw new ConflictException('This import owns immutable bytes. Start a new import instead of refreshing it.');
    }

    // Charge quota only for the NET new bytes (a re-import replaces in place).
    const priorBytes = existing ? Number(existing.fileSize) : 0;
    if (buffer.length > priorBytes) {
      await this.assertStorageQuota(orgId, buffer.length - priorBytes);
    }

    // Imports are upserts keyed by (org, importSource, importRef): the blob is
    // namespaced by the SAME synthetic checksum so re-importing reuses one blob
    // and overwrites its bytes IN PLACE at a stable key (a Canva re-export shows
    // the new version without re-placing it in compositions). The synthetic
    // checksum is unique across sources so it never collides with an upload's
    // real sha256 on the blob's (org, checksum) constraint.
    const checksum = createHash('sha256')
      .update(params.importSource + ':' + params.importRef)
      .digest('hex');
    const ext =
      mime === 'application/pdf' ? 'pdf' : mime.includes('jpeg') ? 'jpg' : 'png';

    // Find-or-create the import blob, then ALWAYS re-put the bytes (the import
    // path is a refresh, so even a reused blob's object must be overwritten).
    const { content } = await this.findOrCreateBlob({
      orgId,
      checksum,
      mediaType,
      buffer,
      mimeType: mime,
      fileSize: buffer.length,
      buildStorageKey: (id) =>
        'org/' + orgId + '/import/' + params.importSource + '/' + id + '.' + ext,
    });
    try {
      await this.storage.putObject(content.storageKey, buffer, mime, buffer.length);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Storage re-put failed for import blob ' + content.storageKey + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to persist imported asset');
    }
    // Refresh the blob's byte metadata (size/mime can change on re-import) and
    // reset its processing state so the worker re-derives the thumbnail.
    content.mimeType = mime;
    content.fileSize = buffer.length;
    content.status = mediaType === MediaType.IMAGE ? 'processing' : 'ready';
    content.transcodeStatus = mediaType === MediaType.IMAGE ? 'pending' : 'skipped';
    const savedContent = await this.mediaContentRepo.save(content);

    // Upsert the file-entry. On re-import update the existing row in place; on a
    // first import create a new entry linked to the blob.
    const entity =
      existing ??
      this.mediaRepo.create({
        id: randomUUID(),
        organizationId: orgId,
        importSource: params.importSource,
        importRef: params.importRef,
        uploadedByUserId,
        tags: [],
        folderId: null,
      });
    entity.fileName = params.name.slice(0, 512);
    entity.originalName = params.name.slice(0, 512);
    Object.assign(entity, this.denormalizeBlobFields(savedContent));
    // The blob's denormalized status already reflects ready/processing; for a
    // PDF import keep it READY (no media-worker job), for an image PROCESSING.
    entity.status =
      mediaType === MediaType.IMAGE
        ? MediaAssetStatus.PROCESSING
        : MediaAssetStatus.READY;

    let saved: MediaAsset;
    try {
      saved = await this.mediaRepo.save(entity);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'importFromUrl');
    }

    // Enqueue the standard media pipeline (thumbnail + image optimize) for the
    // imported image. A PDF gets no media-worker job (the office worker owns
    // per-page rendering; a raw import is just stored).
    if (mediaType === MediaType.IMAGE) {
      try {
        await this.mediaQueue.add(
          'process',
          {
            mediaId: saved.id,
            organizationId: orgId,
            mimeType: savedContent.mimeType,
            storageKey: savedContent.storageKey,
            contentId: savedContent.id,
          } satisfies MediaJobData,
          { jobId: this.processJobId(savedContent.id) },
        );
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.warn(
          'Failed to enqueue process job for imported ' + saved.id + ': ' + err.message,
        );
      }
    }

    this.logger.log(
      (existing ? 'Re-imported' : 'Imported') +
        ' ' +
        params.importSource +
        ' asset ' +
        params.importRef +
        ' → media ' +
        saved.id +
        ' (blob ' +
        savedContent.id +
        ') in org ' +
        orgId,
    );
    return saved;
  }

  // ────────────────────────────────────────────────────────────
  // External video streams (HLS / progressive file, optional auth)
  // ────────────────────────────────────────────────────────────

  /**
   * Create a STREAM media asset from an external URL played in a real
   * `<video>` (HLS via hls.js, or a progressive `file` source). Like an
   * EMBED it has NO bucket object, NO checksum, NO quota charge, and NO
   * media-worker job — the bytes live on the third-party host. The protocol
   * is gated to the browser-native subset (`hls`/`file` in v1); any reserved
   * protocol is rejected with a "needs a customer restream gateway" message.
   *
   * When auth is requested an associated `stream_connections` row is created;
   * the WRITE-ONLY `secret` is encrypted at rest immediately (the plaintext
   * is dropped) and NEVER logged.
   *
   * Tenant + per-client ownership mirror `create()`.
   */
  async createStream(
    orgId: string,
    uploadedByUserId: string,
    dto: CreateStreamDto,
  ): Promise<{ asset: MediaAsset; connection: StreamConnection | null }> {
    this.assertBrowserNativeProtocol(dto.protocol);
    const authType = dto.authType ?? StreamAuthType.NONE;
    this.assertSupportedAuthType(authType);
    // A secret can only be stored if the cipher key is configured — fail fast
    // (before creating the asset) rather than silently dropping the secret.
    if (dto.secret && dto.secret.length > 0 && !this.secretCipher.isConfigured()) {
      throw new BadRequestException(
        'Stream auth secrets require STREAM_SECRET_ENC_KEY to be configured on the server',
      );
    }

    const name =
      dto.name && dto.name.trim().length > 0
        ? dto.name.trim()
        : streamDisplayName(dto.url);

    const entity = this.mediaRepo.create({
      id: randomUUID(),
      organizationId: orgId,
      fileName: name,
      originalName: dto.url,
      mediaType: MediaType.STREAM,
      // application/vnd.apple.mpegurl for HLS, video/mp4 as an honest default
      // for a progressive file source — keeps mime-branching consumers sane.
      mimeType:
        dto.protocol === StreamProtocol.HLS
          ? 'application/vnd.apple.mpegurl'
          : 'video/mp4',
      fileSize: 0,
      width: null,
      height: null,
      duration: null,
      // The library card reads `url`; surface the external URL. The response
      // DTO maps `url` → externalUrl for stream assets (not a bucket object).
      url: dto.url,
      thumbnailUrl: null,
      storageKey: null,
      checksumSha256: null,
      externalUrl: dto.url,
      embedProvider: null,
      streamProtocol: dto.protocol,
      tags: dto.tags ?? [],
      // Streams are immediately playable — nothing to transcode/optimize.
      status: MediaAssetStatus.READY,
      uploadedByUserId,
    });

    const savedAsset = await this.saveEntryWithFileNameSuffix(entity, 'createStream');

    // Deliberately NO `this.mediaQueue.add(...)`: a stream has no object for
    // the media worker to process (mirrors the EMBED gating).

    let connection: StreamConnection | null = null;
    if (this.connectionIsMeaningful(authType, dto.secret)) {
      try {
        connection = await this.persistStreamConnection({
          orgId,
          createdByUserId: uploadedByUserId,
          mediaAssetId: savedAsset.id,
          authType,
          username: dto.username,
          headerName: dto.headerName,
          refreshEndpoint: dto.refreshEndpoint,
          secret: dto.secret,
        });
      } catch (error: unknown) {
        // Roll back the orphaned asset so a failed connection write doesn't
        // leave a credential-less stream the operator thinks is authenticated.
        await this.mediaRepo.delete({ id: savedAsset.id }).catch(() => undefined);
        throw this.wrapPersistError(error, 'createStream connection');
      }
    }

    // Log WITHOUT the secret — only the non-sensitive shape.
    this.logger.log(
      'Created stream media ' + savedAsset.id + ' (' + dto.protocol + ', auth=' +
        authType + ', hasSecret=' + String(Boolean(connection?.secretCiphertext)) +
        ') in org ' + orgId + ' by user ' + uploadedByUserId,
    );
    return { asset: savedAsset, connection };
  }

  /**
   * Update a STREAM asset + its connection. Tenant + ownership via findOne.
   * Secret semantics: absent ⇒ keep, empty string ⇒ clear, non-empty ⇒
   * re-encrypt. Never logs the secret.
   */
  async updateStream(
    orgId: string,
    id: string,
    dto: UpdateStreamDto,
    ownership?: MediaOwnershipScope,
  ): Promise<{ asset: MediaAsset; connection: StreamConnection | null }> {
    const asset = await this.findOne(orgId, id, ownership);
    if (asset.mediaType !== MediaType.STREAM) {
      throw new BadRequestException('Media asset ' + id + ' is not a stream');
    }
    if (dto.protocol !== undefined) {
      this.assertBrowserNativeProtocol(dto.protocol);
      asset.streamProtocol = dto.protocol;
      asset.mimeType =
        dto.protocol === StreamProtocol.HLS
          ? 'application/vnd.apple.mpegurl'
          : 'video/mp4';
    }
    if (dto.url !== undefined) {
      asset.url = dto.url;
      asset.externalUrl = dto.url;
      asset.originalName = dto.url;
    }
    if (dto.name !== undefined && dto.name.trim().length > 0) {
      asset.fileName = dto.name.trim();
    }
    if (dto.tags !== undefined) asset.tags = dto.tags;

    let savedAsset: MediaAsset;
    try {
      savedAsset = await this.mediaRepo.save(asset);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'updateStream');
    }

    const connection = await this.upsertStreamConnectionOnUpdate(
      orgId,
      savedAsset.id,
      ownership?.userId ?? savedAsset.uploadedByUserId,
      dto,
    );

    this.logger.log(
      'Updated stream media ' + id + ' in org ' + orgId +
        ' (authType=' + String(connection?.authType ?? 'none') +
        ', hasSecret=' + String(Boolean(connection?.secretCiphertext)) + ')',
    );
    return { asset: savedAsset, connection };
  }

  /**
   * Load the (org-scoped) stream connection for a media asset, or null when
   * none exists. NO ownership filter here — used by the player resolver which
   * runs after the screen-token boundary, exactly like resolveForPlayer.
   */
  async getStreamConnection(
    orgId: string,
    mediaAssetId: string,
  ): Promise<StreamConnection | null> {
    return this.streamConnectionRepo.findOne({
      where: { organizationId: orgId, mediaAssetId },
    });
  }

  /**
   * Batch-load stream connections for a set of media asset ids (org-scoped),
   * keyed by mediaAssetId. Used by the composition player resolver to resolve
   * many stream placements in one query.
   */
  async getStreamConnectionsByAssetIds(
    orgId: string,
    mediaAssetIds: string[],
  ): Promise<Map<string, StreamConnection>> {
    const out = new Map<string, StreamConnection>();
    if (mediaAssetIds.length === 0) return out;
    const rows = await this.streamConnectionRepo.find({
      where: { organizationId: orgId, mediaAssetId: In(mediaAssetIds) },
    });
    for (const row of rows) out.set(row.mediaAssetId, row);
    return out;
  }

  /** Reject any protocol outside the browser-native subset (v1 gate). */
  private assertBrowserNativeProtocol(protocol: StreamProtocol): void {
    if (!BROWSER_NATIVE_STREAM_PROTOCOLS.includes(protocol)) {
      throw new BadRequestException(
        'Stream protocol "' + protocol + '" is not supported yet — it needs a ' +
          'customer restream gateway to convert it to a browser-playable form. ' +
          'Supported protocols: ' + BROWSER_NATIVE_STREAM_PROTOCOLS.join(', ') + '.',
      );
    }
  }

  /** Reject the reserved COOKIE auth type (v1). */
  private assertSupportedAuthType(authType: StreamAuthType): void {
    if (authType === StreamAuthType.COOKIE) {
      throw new BadRequestException(
        'Stream auth type "cookie" is not supported yet — use none, basic, ' +
          'bearer, header, or signedUrl.',
      );
    }
  }

  /**
   * Whether a connection row is worth persisting: any non-NONE auth type, or
   * a secret was supplied. (NONE + no secret ⇒ no row — a public stream.)
   */
  private connectionIsMeaningful(
    authType: StreamAuthType,
    secret: string | undefined,
  ): boolean {
    return authType !== StreamAuthType.NONE || (secret !== undefined && secret.length > 0);
  }

  /**
   * Create the stream_connections row, encrypting the secret (if any) at rest.
   * The plaintext is used only to compute the ciphertext + a masked hint and
   * is then dropped (never stored, never logged).
   */
  private async persistStreamConnection(params: {
    orgId: string;
    createdByUserId: string;
    mediaAssetId: string;
    authType: StreamAuthType;
    username?: string;
    headerName?: string;
    refreshEndpoint?: string;
    secret?: string;
  }): Promise<StreamConnection> {
    const hasSecret = params.secret !== undefined && params.secret.length > 0;
    const row = this.streamConnectionRepo.create({
      id: randomUUID(),
      organizationId: params.orgId,
      mediaAssetId: params.mediaAssetId,
      createdByUserId: params.createdByUserId,
      authType: params.authType,
      username: params.username ?? null,
      headerName: params.headerName ?? null,
      refreshEndpoint: params.refreshEndpoint ?? null,
      secretCiphertext: hasSecret ? this.secretCipher.encrypt(params.secret as string) : null,
      secretHint: hasSecret ? this.secretCipher.mask(params.secret as string) : null,
    });
    return this.streamConnectionRepo.save(row);
  }

  /**
   * Upsert the connection on a stream update. Loads the existing row (if any)
   * and applies the PATCH semantics:
   *   - authType/username/headerName/refreshEndpoint: overwrite when supplied.
   *   - secret: absent ⇒ keep ciphertext+hint; '' ⇒ clear; non-empty ⇒ replace.
   * Creates a row on demand if auth was requested but none existed yet.
   */
  private async upsertStreamConnectionOnUpdate(
    orgId: string,
    mediaAssetId: string,
    createdByUserId: string,
    dto: UpdateStreamDto,
  ): Promise<StreamConnection | null> {
    if (dto.authType !== undefined) this.assertSupportedAuthType(dto.authType);

    const touchesConnection =
      dto.authType !== undefined ||
      dto.username !== undefined ||
      dto.headerName !== undefined ||
      dto.refreshEndpoint !== undefined ||
      dto.secret !== undefined;

    let existing = await this.streamConnectionRepo.findOne({
      where: { organizationId: orgId, mediaAssetId },
    });

    if (!touchesConnection) return existing;

    if (!existing) {
      existing = this.streamConnectionRepo.create({
        id: randomUUID(),
        organizationId: orgId,
        mediaAssetId,
        createdByUserId,
        authType: dto.authType ?? StreamAuthType.NONE,
        username: dto.username ?? null,
        headerName: dto.headerName ?? null,
        refreshEndpoint: dto.refreshEndpoint ?? null,
        secretCiphertext: null,
        secretHint: null,
      });
    } else {
      if (dto.authType !== undefined) existing.authType = dto.authType;
      if (dto.username !== undefined) existing.username = dto.username;
      if (dto.headerName !== undefined) existing.headerName = dto.headerName;
      if (dto.refreshEndpoint !== undefined) existing.refreshEndpoint = dto.refreshEndpoint;
    }

    // Secret PATCH semantics.
    if (dto.secret !== undefined) {
      if (dto.secret.length === 0) {
        existing.secretCiphertext = null;
        existing.secretHint = null;
      } else {
        if (!this.secretCipher.isConfigured()) {
          throw new BadRequestException(
            'Stream auth secrets require STREAM_SECRET_ENC_KEY to be configured on the server',
          );
        }
        existing.secretCiphertext = this.secretCipher.encrypt(dto.secret);
        existing.secretHint = this.secretCipher.mask(dto.secret);
      }
    }

    try {
      return await this.streamConnectionRepo.save(existing);
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'updateStream connection');
    }
  }

  async update(
    orgId: string,
    id: string,
    dto: UpdateMediaDto,
    ownership?: MediaOwnershipScope,
  ): Promise<MediaAsset> {
    const asset = await this.findOne(orgId, id, ownership);
    const renamed = dto.fileName !== undefined && dto.fileName !== asset.fileName;
    if (dto.fileName !== undefined) asset.fileName = dto.fileName;
    if (dto.tags !== undefined) asset.tags = dto.tags;
    try {
      // A rename into an occupied (org, folder, name) slot auto-suffixes rather
      // than 409-ing (RFC §6.2). Saving an unchanged name is a no-op against the
      // unique index (the row's own tuple is excluded), so only a true rename
      // collision triggers the suffix loop.
      const saved = renamed
        ? await this.saveEntryWithFileNameSuffix(asset, 'update')
        : await this.mediaRepo.save(asset);
      this.logger.log('Updated media ' + id + ' metadata in org ' + orgId);
      return saved;
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'update');
    }
  }

  /**
   * Move a file-entry into a folder (RFC §6.2). `folderId === null` ⇒ the org
   * root; a UUID ⇒ that folder (which MUST belong to the same org — a foreign /
   * missing folder is a 404, never a cross-tenant move). No object is touched
   * (keys are content-addressed). On a `(org, folder, name)` collision at the
   * destination the file name auto-suffixes (`logo.png` → `logo (2).png`) via
   * the shared Phase-1 helper — a move never blocks or overwrites.
   *
   * Tenant-isolated: `findOne` enforces (id, org[, uploader]); the folder check
   * filters by org. A no-op move (already in `folderId`) short-circuits.
   */
  async move(
    orgId: string,
    id: string,
    folderId: string | null,
    ownership?: MediaOwnershipScope,
  ): Promise<MediaAsset> {
    const asset = await this.findOne(orgId, id, ownership);

    if (folderId !== null) {
      const folder = await this.mediaFolderRepo.findOne({
        where: { id: folderId, organizationId: orgId },
      });
      if (!folder) {
        throw new NotFoundException(
          'Folder ' + folderId + ' not found in this organization',
        );
      }
    }

    // No-op move: the entry is already in the destination folder. Return as-is
    // so we don't churn the unique index (a re-save of the same name would just
    // succeed against the row's own tuple anyway, but skipping is clearer).
    if ((asset.folderId ?? null) === folderId) {
      return asset;
    }

    asset.folderId = folderId;
    let saved: MediaAsset;
    try {
      saved = await this.saveEntryWithFileNameSuffix(asset, 'move');
    } catch (error: unknown) {
      throw this.wrapPersistError(error, 'move');
    }
    this.logger.log(
      'Moved media ' + id + ' to folder ' + (folderId ?? 'root') +
        ' in org ' + orgId + ' (name "' + saved.fileName + '")',
    );
    return saved;
  }

  async remove(
    orgId: string,
    id: string,
    ownership?: MediaOwnershipScope,
  ): Promise<void> {
    let asset = await this.findOne(orgId, id, ownership);

    // Content-addressed storage (RFC §6.3): deleting a media ENTRY removes ONLY
    // the `media_assets` row. The bytes (the blob + its thumbnail/HLS/variants)
    // are left for `BlobGcSweepService`, which reclaims them once the blob has
    // ZERO referencing entries and is past the grace TTL. This is what makes a
    // hard-linked file safe to delete: another entry may still point at the same
    // blob, so deleting the object here would corrupt the surviving reference.
    // EMBED/STREAM entries have no objects. Unlinked pending uploads instead
    // transfer their key/charge to quarantined writer-retirement debt below.
    try {
      asset = await this.mediaRepo.manager.transaction(async manager => {
        // Match finalization's Org -> entry lock order. The initial read is only
        // a visibility check; a concurrent finalizer may have linked the entry.
        const org = await manager.getRepository(Organization).findOne({
          where: { id: orgId }, lock: { mode: 'pessimistic_write' },
        });
        if (!org) throw new NotFoundException('Workspace not found');
        const entries = manager.getRepository(MediaAsset);
        const where = ownership && !ownership.isSuperAdmin
          ? { id, organizationId: orgId, uploadedByUserId: ownership.userId }
          : { id, organizationId: orgId };
        const current = await entries.findOne({ where, lock: { mode: 'pessimistic_write' } });
        if (!current) throw new NotFoundException('Media asset not found in this organization');
        if (current.contentId === null && current.status === MediaAssetStatus.PENDING_UPLOAD) {
          await enqueueMediaCleanupJob(manager, { kind: 'pending-upload', asset: current });
        }
        await entries.remove(current);
        return current;
      });
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Media retirement transaction failed', new Error('Media retirement context').stack);
      throw new InternalServerErrorException('Failed to remove media asset');
    }

    // CDN edge-purge is still sensible: if this WAS the last reference the
    // bytes are about to be reclaimed, and even if not, purging a private-bucket
    // key the edge no longer needs to serve is harmless. The sweep cannot purge
    // the edge (it has no per-key CDN context), so do the best-effort purge here
    // for the (common) single-reference case. `CdnPurgeService.purge` swallows
    // provider errors internally.
    if (asset.storageKey) {
      void this.cdnPurge.purge(asset.storageKey);
    }

    this.logger.log(
      'Deleted media entry ' + id + ' from org ' + orgId +
        ' (blob ' + (asset.contentId ?? 'none') + ' left for the GC sweep)',
    );
  }

  /**
   * Session 6.8 / Track B — operator-initiated re-optimization.
   *
   * Re-enqueues the existing media row through the standard processing
   * pipeline. Used after a quality-bump rollout so existing assets pick
   * up the new transcoder/optimizer settings without forcing operators
   * to re-upload.
   *
   * Tenant-isolated: `findOne` enforces (id, orgId), so a caller in
   * another org gets a 404 before the queue is touched.
   *
   * The returned `jobId` is the BullMQ job id — useful for the operator
   * UI to poll status if we ever expose a job-status endpoint.
   */
  async reprocess(
    orgId: string,
    id: string,
    userId: string,
    ownership?: MediaOwnershipScope,
  ): Promise<{ jobId: string }> {
    const media = await this.findOne(orgId, id, ownership);
    if (media.contentId) {
      const blob = await this.mediaContentRepo.findOne({ where: { id: media.contentId, organizationId: orgId } });
      if (blob?.isImmutable) throw new ConflictException('This image owns an immutable imported revision. Import a new revision instead of reprocessing it.');
    }
    // EMBED + STREAM assets have no bucket object — there is nothing for the
    // media worker to thumbnail / transcode / optimize. Reject rather than
    // enqueue a job whose `storageKey` would be NULL.
    if (
      media.mediaType === MediaType.EMBED ||
      media.mediaType === MediaType.STREAM ||
      !media.storageKey
    ) {
      throw new BadRequestException(
        'External (embed/stream) assets have no stored object and cannot be reprocessed',
      );
    }
    const storageKey = media.storageKey;
    this.logger.log(
      'Re-enqueuing media ' + id + ' for reprocessing (user=' + userId +
        ', org=' + orgId + ')',
    );
    const jobId = this.processJobId(media.contentId ?? media.id);
    // BullMQ dedup gotcha: a job in a TERMINAL state (completed/failed) with
    // the same deterministic id BLOCKS a re-add until it is removed — the
    // removeOnComplete age cap means it can linger for days, silently turning
    // every operator reprocess into a no-op. Remove the stale terminal job
    // first. An ACTIVE/WAITING job is deliberately left alone: the duplicate
    // add below is then a queue-level no-op, which is exactly the dedup this
    // jobId exists for. Best-effort — a cleanup failure logs and falls through
    // to the add (worst case: the add dedups against the stale job, same as
    // before this guard existed).
    try {
      const existing = await this.mediaQueue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (state === 'completed' || state === 'failed') {
          await existing.remove();
        }
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Stale-job cleanup before reprocess of ' + id + ' failed (' +
          err.message + '); proceeding with enqueue',
      );
    }
    const job = await this.mediaQueue.add(
      'process',
      {
        mediaId: media.id,
        organizationId: media.organizationId,
        mimeType: media.mimeType,
        storageKey,
        // Re-derive artifacts onto the blob (if this entry links one) so every
        // hard-link picks up the re-optimized variants. A contentless legacy row
        // falls back to the entry-keyed write in the processor.
        contentId: media.contentId ?? undefined,
      } satisfies MediaJobData,
      { jobId },
    );
    if (!job.id) {
      throw new InternalServerErrorException(
        'BullMQ failed to assign a job id',
      );
    }
    return { jobId: String(job.id) };
  }

  // ---- Track B (Session 6.3) — Presigned S3 direct uploads ----

  /** Shared pure admission policy for legacy direct uploads and controlled reservations. */
  validateDirectUploadInput(dto: Pick<PresignedUploadDto, 'filename' | 'mimeType' | 'size'>): { mediaType: MediaType; mimeType: string } {
    if (typeof dto.filename !== 'string' || dto.filename.length < 1 || dto.filename.length > 255 || /\p{Cc}/u.test(dto.filename)) {
      throw new BadRequestException('Upload filename is invalid');
    }
    if (typeof dto.mimeType !== 'string' || dto.mimeType.length > 128) throw new BadRequestException('Upload MIME type is invalid');
    const mediaType = this.resolveMediaType(dto.mimeType, dto.filename);
    const mimeType = normalizeUploadMime(dto.mimeType, dto.filename);
    if (mimeType === 'image/svg+xml') throw new BadRequestException('SVG direct uploads require a separate sanitizing import; use PNG, JPEG or WebP for this upload path');
    if (!Number.isSafeInteger(dto.size) || dto.size < 1 || dto.size > MAX_DIRECT_UPLOAD_BYTES) {
      throw new BadRequestException('Upload size must be a positive safe integer within the direct-upload limit');
    }
    return { mediaType, mimeType };
  }

  /**
   * Step 1 of the presigned-upload flow. Inserts a `pending_upload` row
   * and hands back a 1h S3 PUT URL. The row carries an optimistic
   * `fileSize` (the body-declared `size`) that `finalize` replaces with
   * the authoritative `HeadObject` value after the browser completes
   * the PUT — so quota accounting uses the trusted number.
   */
  async createPendingUpload(
    orgId: string,
    uploadedByUserId: string,
    dto: PresignedUploadDto,
  ): Promise<CreatePresignedUploadResult> {
    // Validate mime against the shared allow-list — the DTO only checks
    // syntactic well-formedness.
    const { mediaType, mimeType: storedMime } = this.validateDirectUploadInput(dto);
    // Canonical audio MIME when the client declared an ambiguous type for a
    // trusted audio extension (see normalizeUploadMime) — the presigned PUT and
    // the stored record then carry a playable Content-Type.
    if (!this.storage.copyObjectVerified) throw new ServiceUnavailableException('Protected upload verification is unavailable');

    const mediaId = randomUUID();
    const safeName = sanitizeFileName(dto.filename);
    const storageKey = 'raw/' + orgId + '/' + mediaId + '/' + safeName;

    // The pending-upload entry carries no blob yet (contentId NULL) — the blob
    // is minted on finalize(). Its `fileName` still occupies the
    // (org, root, name) namespace, so auto-suffix on a collision exactly like
    // the multipart path. (checksumSha256 keeps a per-row placeholder for back-
    // compat with code that still reads it; the (org, checksum) constraint it
    // used to satisfy now lives on media_contents, which this row doesn't touch.)
    let saved: MediaAsset | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < MAX_SUFFIX_ATTEMPTS; attempt++) {
      const fileName = attempt === 0 ? safeName : suffixFileName(safeName, attempt + 1);
      try {
        saved = await this.mediaRepo.manager.transaction(async (manager) => {
          const org = await manager.getRepository(Organization).findOne({
            where: { id: orgId }, lock: { mode: 'pessimistic_write' },
          });
          if (!org) throw new NotFoundException('Workspace not found');
          if (org.suspendedAt) throw new ForbiddenException({ code: 'ORG_SUSPENDED', message: 'Workspace is suspended' });
          await this.assertStorageQuota(orgId, dto.size, manager);
          const repo = manager.getRepository(MediaAsset);
          const entity = repo.create({
            id: mediaId,
            organizationId: orgId,
            fileName,
            originalName: dto.filename,
            mediaType,
            mimeType: storedMime,
            // The signed exact byte count holds admission capacity until
            // finalize() replaces this with storage-verified blob accounting.
            fileSize: dto.size,
            width: null,
            height: null,
            duration: null,
            // No public URL until finalize. The empty value preserves the
            // existing NOT NULL pending-row contract.
            url: '',
            thumbnailUrl: null,
            storageKey,
            folderId: null,
            contentId: null,
            checksumSha256: 'pending:' + mediaId.replace(/-/g, '').slice(0, 56),
            tags: [],
            status: MediaAssetStatus.PENDING_UPLOAD,
            uploadedByUserId,
          });
          return repo.save(entity);
        });
        break;
      } catch (error: unknown) {
        if (error instanceof HttpException) throw error;
        if (this.isOrgFolderNameUniqueViolation(error)) {
          lastError = error;
          continue;
        }
        throw this.wrapPersistError(error, 'createPendingUpload');
      }
    }
    if (!saved) {
      throw this.wrapPersistError(lastError, 'createPendingUpload');
    }

    let uploadUrl: string;
    try {
      uploadUrl = await this.storage.getPresignedUploadUrl(
        storageKey,
        storedMime,
        dto.size,
        3600,
      );
    } catch {
      // Roll the row back — leaving it would cost us a quota slot on an
      // unusable asset until the pending-upload sweep runs.
      await this.mediaRepo.delete({ id: mediaId, organizationId: orgId }).catch(() => {
        this.logger.warn(
          'Pending direct-upload rollback failed',
          new Error('Pending direct-upload rollback failed').stack,
        );
      });
      this.logger.error(
        'Direct-upload URL preparation failed',
        new Error('Direct-upload URL preparation failed').stack,
      );
      throw new InternalServerErrorException(
        'Failed to prepare direct upload — please retry',
      );
    }

    const expiresAt = new Date(Date.now() + 3600 * 1000);
    this.logger.log(
      'Direct-upload URL prepared (' + String(dto.size) + ' bytes)',
    );
    return { asset: saved, uploadUrl, expiresAt };
  }

  /**
   * Step 2 of the presigned-upload flow. Verifies the object landed in
   * S3 (with retries to cover eventual-consistency windows on non-AWS
   * backends), replaces the optimistic row fields with authoritative
   * values, flips status to `processing`, and enqueues the worker job.
   */
  async finalizePendingUpload(
    orgId: string,
    mediaId: string,
    ownership?: MediaOwnershipScope,
  ): Promise<MediaAsset> {
    const candidate = await this.findOne(orgId, mediaId, ownership);
    const storageKey = this.pendingUploadKey(candidate, mediaId);
    if (!this.storage.copyObjectVerified) throw new ServiceUnavailableException('Protected upload verification is unavailable');

    // A preflight HEAD covers propagation retries without holding a DB lock.
    // Finalization must HEAD again under the entry lock: a successful origin
    // delete followed by sweep rollback can leave this same pending row/key.
    let head: { contentLength: number; etag: string } | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        head = await this.storage.headObject(storageKey,
          AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })));
      } catch {
        this.logger.error('Direct-upload verification failed', new Error('Direct-upload verification failed').stack);
        throw new InternalServerErrorException('Failed to verify upload — please retry');
      }
      if (head) break;
      if (attempt < 2) await new Promise<void>(resolve => setTimeout(resolve, 500));
    }
    if (!head) {
      throw new ConflictException({
        code: MEDIA_ERROR_CODES.UPLOAD_NOT_FOUND,
        message: 'Uploaded object was not found — please retry the upload',
        details: { mediaId },
      });
    }
    if (!Number.isSafeInteger(head.contentLength) || head.contentLength < 1) {
      throw new ServiceUnavailableException('Uploaded object size is unavailable');
    }
    let plan: ProtectedUploadPlan;
    try {
      plan = await this.mediaRepo.manager.transaction(async manager => {
        const org = await manager.getRepository(Organization).findOne({
          where: { id: orgId }, lock: { mode: 'pessimistic_write' },
        });
        if (!org) throw new NotFoundException('Workspace not found');
        if (org.suspendedAt) throw new ForbiddenException({ code: 'ORG_SUSPENDED', message: 'Workspace is suspended' });
        const assets = manager.getRepository(MediaAsset);
        const asset = await assets.findOne({
          where: { id: mediaId, organizationId: orgId,
            ...(ownership && !ownership.isSuperAdmin ? { uploadedByUserId: ownership.userId } : {}) },
          lock: { mode: 'pessimistic_write' },
        });
        if (!asset) throw new NotFoundException('Media asset not found in this organization');
        if (this.pendingUploadKey(asset, mediaId) !== storageKey) {
          throw new ConflictException('Pending upload changed — please retry verification');
        }
        const verified = await this.storage.headObject(storageKey,
          AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })));
        if (!verified) throw new ConflictException({
          code: MEDIA_ERROR_CODES.UPLOAD_NOT_FOUND,
          message: 'Uploaded object was not found — please retry the upload', details: { mediaId },
        });
        if (!Number.isSafeInteger(verified.contentLength) || verified.contentLength < 1) {
          throw new ServiceUnavailableException('Uploaded object size is unavailable');
        }
        if (verified.contentLength !== asset.fileSize) throw new ConflictException('Uploaded bytes do not match the reserved size; the pending upload remains owned');
        const jobs = manager.getRepository(MediaCleanupJob);
        const existing = await jobs.findOne({ where: { organizationId: orgId, sourceKind: In(ACTIVE_UPLOAD_COPY_KINDS), sourceId: mediaId }, lock: { mode: 'pessimistic_write' } });
        if (existing) throw new ConflictException('Upload verification already has a reserved attempt; inspect its state before retrying. Storage remains reserved.');
        // The source hold stays on the pending entry. Reserve the additional
        // private-copy overlap BEFORE any provider write, in the same snapshot.
        if (!asset.isSample) await this.assertStorageQuota(orgId, asset.fileSize, manager);
        const id = randomUUID();
        const key = 'protected/' + orgId + '/' + id + '/source';
        await jobs.save(jobs.create({
          id, organizationId: orgId, sourceKind: 'upload-adoption', sourceId: mediaId,
          objectKeys: [key], chargedBytes: asset.isSample ? 0 : asset.fileSize,
          inventoryBytes: 0, expectedRevision: null, attempts: 0, nextAttemptAt: new Date(), verifiedSha256: null, verifiedBytes: null,
        }));
        return { id, key, sourceKey: storageKey, bytes: asset.fileSize, chargedBytes: asset.isSample ? 0 : asset.fileSize, mimeType: asset.mimeType };
      });
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Direct-upload adoption reservation failed', new Error('Direct-upload adoption reservation failed').stack);
      throw new InternalServerErrorException('Failed to reserve protected upload verification — please retry');
    }

    let copied: VerifiedUploadCopy;
    try {
      copied = await this.storage.copyObjectVerified(storageKey, plan.key, plan.mimeType, plan.bytes,
        AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })));
      if (!/^[a-f0-9]{64}$/.test(copied.sha256) || copied.contentLength !== plan.bytes) throw new Error('Protected copy returned invalid verification');
    } catch {
      this.logger.error('Direct-upload adoption outcome is uncertain', new Error('Direct-upload adoption outcome is uncertain').stack);
      throw new ConflictException('Upload verification did not confirm completion. Storage remains reserved; this attempt will not be copied again automatically.');
    }

    await this.checkpointVerifiedUpload(orgId, mediaId, plan, copied);
    return this.adoptVerifiedUpload(orgId, mediaId, ownership, false, { plan, copied });
  }

  private pendingUploadKey(asset: MediaAsset, mediaId: string): string {
    if (asset.status !== MediaAssetStatus.PENDING_UPLOAD) throw new ConflictException({ code: MEDIA_ERROR_CODES.ALREADY_FINALIZED, message: 'Upload has already been finalized', details: { mediaId, status: asset.status } });
    if (!asset.storageKey || asset.contentId != null || !Number.isSafeInteger(asset.fileSize) || asset.fileSize < 1) throw new ServiceUnavailableException('Pending upload state is unavailable');
    if (asset.mimeType === 'image/svg+xml') throw new BadRequestException('SVG direct uploads require a separate sanitizing import; use PNG, JPEG or WebP for this upload path');
    return asset.storageKey;
  }

  private validVerifiedCheckpoint(receipt: MediaCleanupJob, orgId: string, mediaId: string, asset: MediaAsset): boolean {
    return receipt.organizationId === orgId && receipt.sourceId === mediaId && receipt.sourceKind === 'upload-verified'
      && Array.isArray(receipt.objectKeys) && receipt.objectKeys.length === 1 && receipt.objectKeys[0] === 'protected/' + orgId + '/' + receipt.id + '/source'
      && typeof receipt.verifiedSha256 === 'string' && /^[a-f0-9]{64}$/.test(receipt.verifiedSha256)
      && Number.isSafeInteger(receipt.verifiedBytes) && receipt.verifiedBytes === asset.fileSize && asset.fileSize > 0
      && receipt.chargedBytes === (asset.isSample ? 0 : asset.fileSize);
  }

  private recoveryLockBusy(error: unknown): boolean {
    const driver: unknown = error instanceof QueryFailedError ? error.driverError : error;
    return typeof driver === 'object' && driver !== null && 'code' in driver && driver.code === '55P03';
  }

  /** This checkpoint records positive ACK+readback evidence; it never infers completion from existence. */
  private async checkpointVerifiedUpload(orgId: string, mediaId: string, plan: ProtectedUploadPlan, copied: VerifiedUploadCopy): Promise<void> {
    try {
      await this.mediaRepo.manager.transaction(async manager => {
        const jobs = manager.getRepository(MediaCleanupJob);
        const receipt = await jobs.findOne({ where: { id: plan.id, organizationId: orgId, sourceId: mediaId }, lock: { mode: 'pessimistic_write' } });
        if (!receipt || !['upload-adoption', 'upload-verified'].includes(receipt.sourceKind) || receipt.objectKeys.length !== 1 || receipt.objectKeys[0] !== plan.key
          || plan.key !== 'protected/' + orgId + '/' + receipt.id + '/source' || receipt.chargedBytes !== plan.chargedBytes || copied.contentLength !== plan.bytes || !/^[a-f0-9]{64}$/.test(copied.sha256)) throw new ServiceUnavailableException('Verified upload checkpoint ownership is unavailable');
        if (receipt.sourceKind === 'upload-verified') {
          if (receipt.verifiedSha256 !== copied.sha256 || receipt.verifiedBytes !== copied.contentLength) throw new ConflictException('Verified upload checkpoint changed');
          return;
        }
        receipt.sourceKind = 'upload-verified';
        receipt.verifiedSha256 = copied.sha256;
        receipt.verifiedBytes = copied.contentLength;
        await jobs.save(receipt);
      });
      this.logger.log('Direct-upload verified copy checkpoint committed');
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Direct-upload checkpoint transaction failed', new Error('Direct-upload checkpoint transaction failed').stack);
      throw new InternalServerErrorException('Upload verification checkpoint outcome is unavailable; check upload status before retrying');
    }
  }

  async getUploadStatus(orgId: string, mediaId: string, ownership?: MediaOwnershipScope): Promise<MediaUploadStatus> {
    try {
      return await this.mediaRepo.manager.transaction<MediaUploadStatus>('REPEATABLE READ', async manager => {
        const asset = await manager.getRepository(MediaAsset).findOne({ where: { id: mediaId, organizationId: orgId,
          ...(ownership && !ownership.isSuperAdmin ? { uploadedByUserId: ownership.userId } : {}) } });
        if (!asset) throw new NotFoundException('Media asset not found in this organization');
        if (asset.status !== MediaAssetStatus.PENDING_UPLOAD) {
          const blob = asset.contentId ? await manager.getRepository(MediaContent).findOne({ where: { id: asset.contentId, organizationId: orgId } }) : null;
          const phase = blob?.sourceSha256 ? asset.status === MediaAssetStatus.READY ? 'ready' : asset.status === MediaAssetStatus.FAILED ? 'failed' : 'processing' : 'legacy-content';
          return { mediaId, phase, canRecover: false };
        }
        const receipts = await manager.getRepository(MediaCleanupJob).find({ where: { organizationId: orgId, sourceId: mediaId, sourceKind: In(ACTIVE_UPLOAD_COPY_KINDS) }, take: 2 });
        if (receipts.length > 1) throw new ServiceUnavailableException('Upload verification ownership is ambiguous');
        const receipt = receipts[0];
        if (!receipt) return { mediaId, phase: 'pending-upload', canRecover: false };
        if (receipt.sourceKind === 'upload-adoption') return { mediaId, phase: 'verification-unconfirmed', canRecover: false };
        if (!this.validVerifiedCheckpoint(receipt, orgId, mediaId, asset)) throw new ServiceUnavailableException('Verified upload checkpoint is unavailable');
        return { mediaId, phase: 'verified-copy', canRecover: true };
      });
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Direct-upload status read failed', new Error('Direct-upload status read failed').stack);
      throw new ServiceUnavailableException('Upload status is unavailable');
    }
  }

  /** Recovery is storage-read-only. Missing state never starts a new copy or recreates an entry. */
  async recoverPendingUpload(orgId: string, mediaId: string, ownership?: MediaOwnershipScope): Promise<MediaAsset> {
    return this.adoptVerifiedUpload(orgId, mediaId, ownership, true);
  }

  private async protectedUploadBlob(manager: EntityManager, orgId: string, plan: ProtectedUploadPlan, copied: VerifiedUploadCopy, lock: { mode: 'pessimistic_write'; onLocked?: 'nowait' }, verifyExisting = false, signal?: AbortSignal): Promise<{ blob: MediaContent; blobIsNew: boolean }> {
    const contents = manager.getRepository(MediaContent);
    // Separate new protected-source identity from legacy ETag/plain hashes.
    // Keep the actual destination SHA256 in its own field and public entry.
    const blobChecksum = createHash('sha256').update('vewport:protected-upload:v1\0' + copied.sha256 + '\0' + plan.mimeType).digest('hex');
    let blob = await contents.findOne({
      where: { organizationId: orgId, checksumSha256: blobChecksum },
      lock,
    });
    const blobIsNew = blob === null;
    if (blob) {
      if (blob.sourceSha256 !== copied.sha256 || blob.fileSize !== plan.bytes || blob.mimeType !== plan.mimeType || !blob.storageKey.startsWith('protected/' + orgId + '/')) throw new ServiceUnavailableException('Protected content identity is unavailable');
      const present = await this.storage.headObject(blob.storageKey, AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })));
      if (!present || present.contentLength !== plan.bytes) throw new ConflictException('Existing protected content needs recovery; the verified copy remains reserved');
      if (verifyExisting) await this.verifyControlledGrantCopy(blob.storageKey, plan.mimeType, plan.bytes, copied.sha256, signal);
      await contents.update({ id: blob.id, organizationId: orgId }, { lastReferencedAt: new Date() });
    } else {
      blob = await contents.save(contents.create({
        id: randomUUID(), organizationId: orgId, checksumSha256: blobChecksum,
        sourceSha256: copied.sha256, storageKey: plan.key, mimeType: plan.mimeType, fileSize: plan.bytes,
        width: null, height: null, duration: null, thumbnailUrl: null,
        renditions: [], hlsManifestKey: null, transcodeStatus: 'pending',
        optimizedVariants: null, status: 'processing', lastReferencedAt: new Date(),
      }));
    }
    return { blob, blobIsNew };
  }

  private async adoptVerifiedUpload(orgId: string, mediaId: string, ownership: MediaOwnershipScope | undefined, recovery: boolean, expected?: { plan: ProtectedUploadPlan; copied: VerifiedUploadCopy }): Promise<MediaAsset> {
    const lock = { mode: 'pessimistic_write' as const, ...(recovery ? { onLocked: 'nowait' as const } : {}) };
    let result: { saved: MediaAsset; blob: MediaContent; blobIsNew: boolean };
    try {
      result = await this.mediaRepo.manager.transaction(async manager => {
        const org = await manager.getRepository(Organization).findOne({ where: { id: orgId }, lock });
        if (!org) throw new NotFoundException('Workspace not found');
        if (org.suspendedAt) throw new ForbiddenException({ code: 'ORG_SUSPENDED', message: 'Workspace is suspended' });
        const assets = manager.getRepository(MediaAsset);
        const asset = await assets.findOne({
          where: { id: mediaId, organizationId: orgId,
            ...(ownership && !ownership.isSuperAdmin ? { uploadedByUserId: ownership.userId } : {}) },
          lock,
        });
        if (!asset) throw new NotFoundException('Media asset not found in this organization');
        const contents = manager.getRepository(MediaContent);
        if (asset.status !== MediaAssetStatus.PENDING_UPLOAD) {
          const current = asset.contentId ? await contents.findOne({ where: { id: asset.contentId, organizationId: orgId }, lock }) : null;
          if (!current?.sourceSha256 || !/^[a-f0-9]{64}$/.test(current.sourceSha256) || !current.storageKey.startsWith('protected/' + orgId + '/')
            || asset.storageKey !== current.storageKey || asset.checksumSha256 !== current.sourceSha256 || asset.fileSize !== current.fileSize || asset.mimeType !== current.mimeType) throw new ConflictException('This media entry has no recoverable protected upload');
          if (expected && (current.sourceSha256 !== expected.copied.sha256 || current.fileSize !== expected.plan.bytes || current.mimeType !== expected.plan.mimeType)) throw new ConflictException('Upload outcome changed during verification');
          await enqueueProtectedMediaProcessing(manager, orgId, current);
          return { saved: asset, blob: current, blobIsNew: false };
        }
        const sourceKey = this.pendingUploadKey(asset, mediaId);
        const jobs = manager.getRepository(MediaCleanupJob);
        const active = await jobs.count({ where: { organizationId: orgId, sourceId: mediaId, sourceKind: In(ACTIVE_UPLOAD_COPY_KINDS) } });
        const receipt = await jobs.findOne({ where: { organizationId: orgId, sourceKind: 'upload-verified', sourceId: mediaId, ...(expected ? { id: expected.plan.id } : {}) }, lock });
        if (active !== 1 || !receipt) throw new ConflictException('Upload copy completion is not durably confirmed; storage remains reserved');
        if (!this.validVerifiedCheckpoint(receipt, orgId, mediaId, asset) || receipt.verifiedBytes === null || receipt.verifiedSha256 === null) throw new ServiceUnavailableException('Verified upload ownership is unavailable');
        const plan: ProtectedUploadPlan = { id: receipt.id, key: receipt.objectKeys[0], sourceKey, bytes: receipt.verifiedBytes, chargedBytes: receipt.chargedBytes ?? -1, mimeType: asset.mimeType };
        const copied: VerifiedUploadCopy = { sha256: receipt.verifiedSha256, contentLength: receipt.verifiedBytes };
        if (expected && (plan.key !== expected.plan.key || plan.sourceKey !== expected.plan.sourceKey || plan.bytes !== expected.plan.bytes || plan.mimeType !== expected.plan.mimeType || copied.sha256 !== expected.copied.sha256)) throw new ConflictException('Upload checkpoint changed during verification');
        if (recovery) {
          if (!this.storage.verifyObjectDigest) throw new ServiceUnavailableException('Read-only upload recovery is unavailable');
          try {
            const readback = await this.storage.verifyObjectDigest(plan.key, plan.mimeType, plan.bytes, AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })));
            if (readback.sha256 !== copied.sha256 || readback.contentLength !== plan.bytes) throw new Error('Verified upload bytes changed');
          } catch {
            this.logger.error('Direct-upload recovery readback failed', new Error('Direct-upload recovery readback failed').stack);
            throw new ConflictException('Verified upload readback did not match its checkpoint; storage remains reserved');
          }
        }
        const { blob, blobIsNew } = await this.protectedUploadBlob(manager, orgId, plan, copied, lock);
        // Source write authority remains live: move its hold to quarantine in
        // the SAME transaction as entry/blob adoption. Never delete it here.
        await enqueueMediaCleanupJob(manager, { kind: 'pending-upload', asset });
        Object.assign(asset, this.denormalizeBlobFields(blob));
        asset.status = !blobIsNew && blob.status === 'ready' ? MediaAssetStatus.READY
          : !blobIsNew && blob.status === 'failed' ? MediaAssetStatus.FAILED : MediaAssetStatus.PROCESSING;
        const saved = await assets.save(asset);
        await enqueueProtectedMediaProcessing(manager, orgId, blob);
        await this.consumeProtectedCopy(manager, orgId, receipt, blobIsNew);
        return { saved, blob, blobIsNew };
      });
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      if (recovery && this.recoveryLockBusy(error)) throw new ConflictException('Upload recovery is busy; retry the status check');
      this.logger.error('Direct-upload finalization transaction failed', new Error('Direct-upload finalization transaction failed').stack);
      throw new InternalServerErrorException('Failed to finalize upload — please retry');
    }
    await this.publishProtectedAdoption(orgId, result);
    return result.saved;
  }

  /** The processing intent already committed with adoption; never wait on Redis here. */
  async publishProtectedAdoption(orgId: string, result: ProtectedUploadAdoptionResult): Promise<void> {
    const { saved, blobIsNew } = result;
    this.logger.log('Finalized media ' + saved.id + ' in org ' + orgId + ' (' + (blobIsNew ? 'new' : 'reused') + ' blob)');
  }

  private async consumeProtectedCopy(manager: EntityManager, orgId: string, receipt: MediaCleanupJob, blobIsNew: boolean): Promise<void> {
    const jobs = manager.getRepository(MediaCleanupJob);
    if (blobIsNew) {
      const removed = await jobs.delete({ id: receipt.id, organizationId: orgId, sourceKind: 'upload-verified' });
      if (removed.affected !== 1) throw new Error('Protected copy ownership transfer was not confirmed');
    } else {
      receipt.sourceKind = 'upload-copy';
      await jobs.save(receipt);
    }
  }

  /** One already-owned copy attempt; its verified destination must match the grant's saved digest. */
  async copyControlledGrant(orgId: string, sourceKey: string, destinationKey: string, mimeType: string, bytes: number, sha256: string, signal?: AbortSignal): Promise<VerifiedUploadCopy> {
    if (!this.storage.copyObjectVerified || !sourceKey.startsWith('uploads/' + orgId + '/') || !destinationKey.startsWith('protected/' + orgId + '/')
      || !/^[a-f0-9]{64}$/.test(sha256)) throw new ServiceUnavailableException('Controlled protected-copy capability is unavailable');
    try {
      const copied = await this.storage.copyObjectVerified(sourceKey, destinationKey, mimeType, bytes,
        AbortSignal.any([AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })), ...(signal ? [signal] : [])]));
      if (copied.sha256 !== sha256 || copied.contentLength !== bytes) throw new Error('Protected destination differs from completed grant');
      return copied;
    } catch {
      this.logger.error('Controlled protected copy remains unconfirmed', new Error('Controlled protected copy remains unconfirmed').stack);
      throw new ConflictException('Controlled protected copy is unconfirmed; retain the original grant and copy hold');
    }
  }

  async verifyControlledGrantCopy(key: string, mimeType: string, bytes: number, sha256: string, signal?: AbortSignal): Promise<void> {
    if (!this.storage.verifyObjectDigest) throw new ServiceUnavailableException('Controlled copy readback is unavailable');
    try {
      const verified = await this.storage.verifyObjectDigest(key, mimeType, bytes,
        AbortSignal.any([AbortSignal.timeout(this.config.get('MEDIA_CLEANUP_IO_TIMEOUT_MS', { infer: true })), ...(signal ? [signal] : [])]));
      if (verified.contentLength !== bytes || verified.sha256 !== sha256) throw new Error('Protected copy checkpoint changed');
    } catch {
      this.logger.error('Controlled protected-copy readback failed', new Error('Controlled protected-copy readback failed').stack);
      throw new ConflictException('Protected copy readback did not match its checkpoint; capacity remains held');
    }
  }

  /** Called under the grant's fresh Org/member/user/grant/receipt transaction fence. */
  async adoptControlledGrantEntry(manager: EntityManager, grant: MediaUploadGrant, receipt: MediaCleanupJob, signal?: AbortSignal): Promise<ProtectedUploadAdoptionResult> {
    signal?.throwIfAborted();
    if (grant.cancellationRequestedAt !== null) throw new ConflictException('Upload cancellation prevents library adoption; original ownership remains held');
    const key = 'protected/' + grant.organizationId + '/' + grant.adoptionReceiptId + '/source';
    if (!grant.finishVerifiedAt || !grant.finishSha256 || receipt.organizationId !== grant.organizationId || receipt.sourceId !== grant.id
      || receipt.id !== grant.adoptionReceiptId || receipt.sourceKind !== 'upload-verified' || receipt.chargedBytes !== grant.expectedBytes
      || receipt.verifiedSha256 !== grant.finishSha256 || receipt.verifiedBytes !== grant.expectedBytes
      || receipt.objectKeys.length !== 1 || receipt.objectKeys[0] !== key) throw new ConflictException('Controlled protected copy ownership changed');
    const { mediaType, mimeType } = this.validateDirectUploadInput({ filename: grant.filename, mimeType: grant.mimeType, size: grant.expectedBytes });
    if (mimeType !== grant.mimeType) throw new ConflictException('Controlled upload MIME changed');
    const assets = manager.getRepository(MediaAsset);
    if (await assets.findOne({ where: { id: grant.id, organizationId: grant.organizationId }, lock: { mode: 'pessimistic_write', onLocked: 'nowait' } })) throw new ConflictException('Controlled media identity is already in use');
    const safeName = sanitizeFileName(grant.filename);
    let fileName: string | undefined;
    for (let attempt = 0; attempt < MAX_SUFFIX_ATTEMPTS; attempt++) {
      const candidate = attempt === 0 ? safeName : suffixFileName(safeName, attempt + 1);
      if (!await assets.findOne({ where: { organizationId: grant.organizationId, folderId: IsNull(), fileName: candidate } })) { fileName = candidate; break; }
    }
    if (!fileName) throw new ConflictException('No available filename; the original protected copy remains held');
    const { blob, blobIsNew } = await this.protectedUploadBlob(manager, grant.organizationId,
      { id: receipt.id, key, sourceKey: grant.stagingPrefix+'source', bytes: grant.expectedBytes, chargedBytes: grant.expectedBytes, mimeType },
      { sha256: grant.finishSha256, contentLength: grant.expectedBytes }, { mode: 'pessimistic_write', onLocked: 'nowait' }, true, signal);
    signal?.throwIfAborted();
    const values = { id: grant.id, organizationId: grant.organizationId, uploadedByUserId: grant.createdByUserId,
      fileName, originalName: grant.filename, mediaType, folderId: null, tags: [], isSample: false,
      ...this.denormalizeBlobFields(blob), status: !blobIsNew && blob.status === 'ready' ? MediaAssetStatus.READY
        : !blobIsNew && blob.status === 'failed' ? MediaAssetStatus.FAILED : MediaAssetStatus.PROCESSING };
    const saved = assets.create(values);
    // INSERT, never save/upsert: even a conflicting UUID cannot overwrite another entry.
    await assets.insert(values);
    await enqueueProtectedMediaProcessing(manager, grant.organizationId, blob);
    await this.consumeProtectedCopy(manager, grant.organizationId, receipt, blobIsNew);
    return { saved, blob, blobIsNew };
  }

  /**
   * Track B (Session 6.7) — server-side image optimizer write-back.
   *
   * Called by the media worker once it has authored webp + avif variants
   * for an image asset. Updates *only* the `optimized_variants` column to
   * minimize write-amplification and to avoid stomping on concurrently
   * updated fields (status, transcodeStatus, …) that the worker writes
   * earlier in the same job.
   *
   * Idempotent: re-processing an asset overwrites the manifest in place —
   * an operator may have replaced the underlying source file, in which
   * case stale variant keys still under `optimized/<id>/…` will be
   * overwritten by the next job at the same stable paths.
   *
   * Note: this method is **not org-scoped** — the worker only ever invokes
   * it with a `mediaId` it loaded by `(id, organizationId)` upfront, so
   * the tenant boundary is enforced one layer above. Direct controller
   * exposure must add an org filter.
   */
  async updateOptimizedVariants(
    mediaId: string,
    variants: OptimizedImageVariants,
  ): Promise<void> {
    try {
      const result = await this.mediaRepo.update(
        { id: mediaId },
        { optimizedVariants: variants },
      );
      if ((result.affected ?? 0) === 0) {
        this.logger.warn(
          'updateOptimizedVariants: media ' + mediaId + ' not found; manifest dropped',
        );
        return;
      }
      const webpCount = variants.webp ? Object.keys(variants.webp).length : 0;
      const avifCount = variants.avif ? Object.keys(variants.avif).length : 0;
      this.logger.log(
        'Persisted optimized variants for media ' + mediaId +
          ' (webp=' + String(webpCount) + ', avif=' + String(avifCount) + ')',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist optimized variants for ' + mediaId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to persist optimized image variants',
      );
    }
  }

  /**
   * Shared storage-quota gate. Used by both the multipart `create()` and
   * the presigned `createPendingUpload()` paths so they can not drift.
   *
   * Throws `ForbiddenException` with the Decision #72 error payload when
   * `incomingBytes` would push the org above its plan limit.
   */
  private async assertStorageQuota(
    orgId: string,
    incomingBytes: number,
    manager?: EntityManager,
  ): Promise<void> {
    const usage = await this.getUsage(orgId, manager);
    if (usage.usedBytes + incomingBytes > usage.limitBytes) {
      this.logger.warn(
        'Org ' + orgId + ' blocked at quota (' + String(usage.usedBytes) + '/' +
          String(usage.limitBytes) + ' + ' + String(incomingBytes) + ' requested)',
      );
      throw new ForbiddenException({
        code: MEDIA_ERROR_CODES.STORAGE_QUOTA_EXCEEDED,
        message: 'Organization storage quota exceeded',
        details: {
          usedBytes: usage.usedBytes,
          limitBytes: usage.limitBytes,
          requestedBytes: incomingBytes,
        },
      });
    }
  }

  // ---- Content-addressed storage (blob) internals ----

  /**
   * Find-or-create the content blob for `(org, checksum)` — the heart of the
   * content-addressed store (RFC §6.1).
   *
   *  - **exists** → reuse it (the soft-link). NO new object is stored and NO
   *    processing is re-run; `created: false`.
   *  - **new** → put the object ONCE at a UUID-derived key, insert the blob in
   *    `processing`, return `created: true` so the caller enqueues the worker.
   *
   * Concurrency: two byte-identical uploads can both miss the pre-check, race
   * the INSERT, and the loser violates `UQ_media_contents_org_checksum`. That is
   * the SAME benign duplicate the pre-check yields — we re-query the winner,
   * drop the orphan object this call wrote, and return the winner as a reuse.
   * (This is the blob-layer move of the old per-entry race handling.)
   */
  private async findOrCreateBlob(params: {
    orgId: string;
    checksum: string;
    mediaType: MediaType;
    buffer: Buffer;
    mimeType: string;
    fileSize: number;
    buildStorageKey: (blobId: string) => string;
  }): Promise<{ content: MediaContent; created: boolean; objectUrl: string | null }> {
    const existing = await this.mediaContentRepo.findOne({
      where: { organizationId: params.orgId, checksumSha256: params.checksum },
    });
    if (existing) {
      this.logger.log(
        'Blob dedupe: content ' + existing.id + ' already stores sha256=' +
          params.checksum.slice(0, 12) + '… for org ' + params.orgId,
      );
      // Refresh the blob's GC clock: a new file-entry is about to soft-link it,
      // so it is freshly referenced. Touching `lastReferencedAt` (NOT
      // `createdAt`) ensures `BlobGcSweepService` judges the grace window from
      // this reuse, never reaping a blob that was just re-referenced (RFC §6.4 /
      // finding #5). Best-effort — a failed touch must not block the dedup.
      await this.touchBlobReference(existing.id);
      // No fresh put URL on reuse; the caller keeps whatever `url` it had (the
      // signer rewrites it from storageKey anyway).
      return { content: existing, created: false, objectUrl: null };
    }

    const blobId = randomUUID();
    const storageKey = params.buildStorageKey(blobId);

    let putResult;
    try {
      putResult = await this.storage.putObject(
        storageKey,
        params.buffer,
        params.mimeType,
        params.fileSize,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Storage put failed for blob ' + storageKey + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to persist upload to object storage');
    }

    const blob = this.mediaContentRepo.create({
      id: blobId,
      organizationId: params.orgId,
      checksumSha256: params.checksum,
      storageKey: putResult.storageKey,
      mimeType: params.mimeType,
      fileSize: params.fileSize,
      width: null,
      height: null,
      duration: null,
      thumbnailUrl: null,
      renditions: [],
      hlsManifestKey: null,
      transcodeStatus: 'pending',
      optimizedVariants: null,
      status: 'processing',
      lastReferencedAt: new Date(),
    });

    try {
      const saved = await this.mediaContentRepo.save(blob);
      return { content: saved, created: true, objectUrl: putResult.url };
    } catch (error: unknown) {
      if (this.isContentChecksumUniqueViolation(error)) {
        const winner = await this.mediaContentRepo.findOne({
          where: { organizationId: params.orgId, checksumSha256: params.checksum },
        });
        if (winner) {
          this.storage.deleteObject(storageKey).catch((cleanupErr: unknown) => {
            const e =
              cleanupErr instanceof Error ? cleanupErr : new Error(String(cleanupErr));
            this.logger.warn(
              'Orphan blob object cleanup failed for ' + storageKey + ': ' + e.message,
            );
          });
          this.logger.log(
            'Blob dedupe (race): content ' + winner.id + ' won the concurrent store ' +
              'for org ' + params.orgId + '; returning existing',
          );
          return { content: winner, created: false, objectUrl: null };
        }
      }
      // Unexpected failure: drop the orphan object, then map the error.
      this.storage.deleteObject(storageKey).catch(() => undefined);
      throw this.wrapPersistError(error, 'findOrCreateBlob');
    }
  }

  /**
   * Bump a blob's `lastReferencedAt` to now — called whenever an existing blob
   * is re-referenced by a new/finalized file-entry (the dedup reuse branches of
   * {@link findOrCreateBlob} and {@link finalizePendingUpload}). This is the GC
   * grace clock: {@link BlobGcSweepService} judges the grace window from
   * `lastReferencedAt`, so a blob that just gained a reference is never reaped
   * inside the window (finding #5). Best-effort: a failed touch logs a warn but
   * never fails the upload — the worst case is a slightly stale clock, and the
   * GC re-checks references under a row lock before deleting anyway.
   */
  private async touchBlobReference(contentId: string): Promise<void> {
    try {
      await this.mediaContentRepo.update(
        { id: contentId },
        { lastReferencedAt: new Date() },
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn(
        'Failed to refresh lastReferencedAt for blob ' + contentId + ': ' + err.message,
      );
    }
  }

  /**
   * Copy the blob's byte-derived fields onto a partial file-entry so the hot
   * read path (URL signer / player payload / media DTO) reads the same columns
   * it always did. The blob is canonical; these are a written-through cache.
   */
  private denormalizeBlobFields(
    content: MediaContent,
    objectUrl?: string | null,
  ): Pick<MediaAsset, 'mimeType' | 'fileSize' | 'width' | 'height' | 'duration' | 'url' | 'thumbnailUrl' | 'storageKey' | 'checksumSha256'
    | 'renditions' | 'hlsManifestKey' | 'transcodeStatus' | 'optimizedVariants' | 'contentId' | 'status'> {
    return {
      mimeType: content.mimeType,
      fileSize: content.fileSize,
      width: content.width,
      height: content.height,
      duration: content.duration,
      // `url` mirrors the blob's stored-object URL. The signer ALWAYS rewrites
      // it from `storageKey` at read time for blob-backed assets, so the exact
      // stored string is informational. When the bytes were just stored we have
      // the real put URL (preserving the prior string shape byte-for-byte); on
      // reuse / backfill we fall back to the storageKey.
      url: objectUrl ?? content.storageKey,
      thumbnailUrl: content.thumbnailUrl,
      storageKey: content.storageKey,
      checksumSha256: content.sourceSha256 ?? content.immutableSha256 ?? content.checksumSha256,
      renditions: content.renditions ?? [],
      hlsManifestKey: content.hlsManifestKey,
      transcodeStatus: content.transcodeStatus,
      optimizedVariants: content.optimizedVariants,
      contentId: content.id,
      // A blob in `ready` ⇒ the entry is immediately playable; a still-processing
      // blob ⇒ the entry shows processing until the worker syncs READY.
      status:
        content.status === 'ready'
          ? MediaAssetStatus.READY
          : content.status === 'failed'
            ? MediaAssetStatus.FAILED
            : MediaAssetStatus.PROCESSING,
    };
  }

  /**
   * Create a file-entry that soft-links a blob, auto-suffixing its `fileName`
   * on a `(org, folder, name)` collision (RFC §6.1 step 4). The folder is root
   * (folderId NULL) in Phase 1 — the folders CRUD that sets a non-null folder
   * lands in Phase 2. Retries deterministically on the name-uniqueness
   * violation: `name.ext` → `name (2).ext` → `name (3).ext`, … up to a bound.
   */
  private async createEntryForBlob(params: {
    orgId: string;
    uploadedByUserId: string;
    content: MediaContent;
    desiredFileName: string;
    originalName: string;
    mediaType: MediaType;
    tags: string[];
    folderId?: string | null;
    objectUrl?: string | null;
  }): Promise<MediaAsset> {
    const folderId = params.folderId ?? null;
    // Build the entity once; the shared suffix-retry loop only mutates its
    // `fileName` between attempts (the denormalized blob fields are stable).
    const entity = this.mediaRepo.create({
      id: randomUUID(),
      organizationId: params.orgId,
      fileName: params.desiredFileName,
      originalName: params.originalName,
      mediaType: params.mediaType,
      tags: params.tags,
      uploadedByUserId: params.uploadedByUserId,
      folderId,
      ...this.denormalizeBlobFields(params.content, params.objectUrl),
    });
    return saveWithFileNameSuffix<MediaAsset>({
      repo: this.mediaRepo,
      entity,
      desiredFileName: params.desiredFileName,
      setFileName: (e, name) => {
        e.fileName = name;
      },
      isCollision: (error) => this.isOrgFolderNameUniqueViolation(error),
      onHardError: (error) => {
        this.logger.warn(
          'Suffix-retry exhausted/failed for "' + params.desiredFileName +
            '" in org ' + params.orgId,
        );
        return this.wrapPersistError(error, 'createEntryForBlob');
      },
    });
  }

  /** Called only by the reserved import transaction, together with its original-result receipt. */
  async createImmutableImportEntry(manager: EntityManager, orgId: string, userId: string, content: MediaContent, assetId: string, name: string): Promise<MediaAsset> {
    if (!manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Immutable import attachment requires an active transaction');
    if (content.organizationId !== orgId || !content.isImmutable || !content.immutableSha256 || content.status !== 'ready') throw new ConflictException('Immutable image is not ready for attachment');
    const repo = manager.getRepository(MediaAsset);
    const desired = sanitizeFileName(name).replace(/\.png$/i, '') + '.png';
    const collision = await repo.findOne({ where: { organizationId: orgId, folderId: IsNull(), fileName: desired } });
    // An ordinary save-retry would abort a PostgreSQL transaction on its first
    // unique violation. Choose a deterministic alternative before inserting.
    const fileName = collision ? desired.slice(0, -4) + ' (' + assetId + ').png' : desired;
    const asset = repo.create({ id: assetId, organizationId: orgId, uploadedByUserId: userId,
      originalName: name, fileName, mediaType: MediaType.IMAGE, folderId: null, tags: [],
      isSample: false, isGlobal: false, importSource: ImportSource.EXTERNAL, importRef: assetId,
      ...this.denormalizeBlobFields(content) });
    const saved = await repo.save(asset);
    this.logger.log('Attached immutable media ' + saved.id + ' in org ' + orgId);
    return saved;
  }

  /**
   * Save a media entry, auto-suffixing its `fileName` on a `(org, folder, name)`
   * collision (RFC §6.1). For the EMBED / STREAM paths whose entity is already
   * built (no blob) — keeps a single deterministic suffix loop in one place.
   * Mutates `entity.fileName` to the accepted value on success.
   */
  private async saveEntryWithFileNameSuffix(
    entity: MediaAsset,
    op: string,
  ): Promise<MediaAsset> {
    const desired = entity.fileName;
    return saveWithFileNameSuffix<MediaAsset>({
      repo: this.mediaRepo,
      entity,
      desiredFileName: desired,
      setFileName: (e, name) => {
        e.fileName = name;
      },
      isCollision: (error) => this.isOrgFolderNameUniqueViolation(error),
      onHardError: (error) => this.wrapPersistError(error, op),
    });
  }

  /** UNIQUE-violation matcher for the blob's `(org, checksum)` constraint. */
  private isContentChecksumUniqueViolation(error: unknown): boolean {
    return isUniqueViolation(error, 'UQ_media_contents_org_checksum');
  }

  /** UNIQUE-violation matcher for the entry's `(org, folder, name)` index. */
  private isOrgFolderNameUniqueViolation(error: unknown): boolean {
    return isUniqueViolation(error, 'UQ_media_assets_org_folder_name');
  }

  // ---- Internals ----

  private resolveMediaType(mime: string, fileName?: string): MediaType {
    if (IMAGE_MIME_ALLOWLIST.has(mime)) return MediaType.IMAGE;
    if (VIDEO_MIME_ALLOWLIST.has(mime)) return MediaType.VIDEO;
    if (AUDIO_MIME_ALLOWLIST.has(mime)) return MediaType.AUDIO;
    if (FONT_MIME_ALLOWLIST.has(mime)) return MediaType.FONT;

    // Ext-fallback: browsers/multer frequently report an audio OR font file as a
    // bare application/octet-stream (or omit the MIME entirely). When the
    // declared MIME is ambiguous but the filename carries a trusted extension,
    // accept it as that type rather than rejecting a legitimate upload. Any
    // other unrecognised MIME still throws below.
    if (fileName && AMBIGUOUS_UPLOAD_MIME.has(mime)) {
      const ext = uploadExtension(fileName);
      if (AUDIO_EXT_ALLOWLIST.has(ext)) return MediaType.AUDIO;
      if (FONT_EXT_ALLOWLIST.has(ext)) return MediaType.FONT;
    }

    throw new BadRequestException({
      code: MEDIA_ERROR_CODES.MEDIA_INVALID_MIME,
      message: 'Mime type "' + mime + '" is not allowed',
      details: {
        allowed: [
          ...IMAGE_MIME_ALLOWLIST,
          ...VIDEO_MIME_ALLOWLIST,
          ...AUDIO_MIME_ALLOWLIST,
          ...FONT_MIME_ALLOWLIST,
        ],
      },
    });
  }

  private extFromFilename(name: string, mime: string): string | null {
    const dot = name.lastIndexOf('.');
    if (dot > 0 && dot < name.length - 1) {
      return name.slice(dot + 1).toLowerCase();
    }
    const mimeMap: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/svg+xml': 'svg',
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'video/quicktime': 'mov',
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/ogg': 'ogg',
      'audio/aac': 'aac',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/webm': 'weba',
      'font/woff2': 'woff2',
      'font/woff': 'woff',
      'font/ttf': 'ttf',
      'font/otf': 'otf',
    };
    return mimeMap[mime] ?? null;
  }

  private wrapPersistError(error: unknown, op: string): Error {
    if (error instanceof QueryFailedError) {
      const msg = error.message.toLowerCase();
      if (msg.includes('duplicate') || msg.includes('unique')) {
        return new ConflictException('Media asset conflicts with an existing row');
      }
    }
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.error('MediaService.' + op + ' failed: ' + err.message, err.stack);
    return new InternalServerErrorException('Failed to ' + op + ' media asset');
  }
}

/**
 * Derive a friendly default name for an embed asset from its URL — the
 * host plus the first path segment (e.g. "youtube.com/watch"). Falls back
 * to the raw URL (truncated) if it can't be parsed.
 */
function embedDisplayName(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const firstSeg = u.pathname.split('/').filter(Boolean)[0];
    const label = firstSeg ? host + '/' + firstSeg : host;
    return label.slice(0, 255);
  } catch {
    return url.slice(0, 255);
  }
}

/**
 * P1b — classify an uploaded file as a `pptx` (PowerPoint / OpenDocument, run
 * through LibreOffice) or `pdf` (poppler) deck, or `null` when it is neither.
 * Matches on MIME first, falling back to the file extension (browsers vary on
 * the Office MIME they report).
 */
function officeKindFromUpload(
  mime: string,
  fileName: string,
): OfficeConvertSourceKind | null {
  const lowerName = fileName.toLowerCase();
  if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf';
  const pptxMimes = new Set([
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.ms-powerpoint',
    'application/vnd.oasis.opendocument.presentation',
  ]);
  if (
    pptxMimes.has(mime) ||
    lowerName.endsWith('.pptx') ||
    lowerName.endsWith('.ppt') ||
    lowerName.endsWith('.odp')
  ) {
    return 'pptx';
  }
  return null;
}

/** Friendly deck name from an upload filename — drop the extension. */
function deckDisplayName(fileName: string): string {
  const base = fileName.replace(/\.[^./\\]+$/, '').trim();
  return (base.length > 0 ? base : 'Imported deck').slice(0, 200);
}

const IMPORT_DOWNLOAD_TIMEOUT_MS = 30_000;
const IMPORT_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024; // 100 MB

/**
 * P1a — download a remote asset (a Canva export URL) to a Buffer, https-only,
 * timeout-guarded, and size-capped. The URL is provider-supplied (from the
 * Canva API response), not user-typed, so it is trusted — but we still bound
 * the time + bytes so a hostile/huge upstream can't hang or OOM the api.
 */
async function downloadRemoteAsset(
  url: string,
): Promise<{ buffer: Buffer; contentType: string | null }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BadRequestException('Import URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BadRequestException('Import URL must be http(s)');
  }
  // SSRF: this path IS reached with a fully caller-controlled URL — the agent
  // API's POST /v1/media/from-url passes `dto.url` straight through here — so the
  // allow-list + DNS check is load-bearing, not just defence in depth. Crucially
  // the fetch below follows redirects MANUALLY via `safeFetch`, re-validating
  // every hop; a plain `redirect: 'follow'` let the upstream 302 to an internal
  // address (e.g. cloud metadata) whose body would then persist as a media asset.
  if (!isPublicUrl(url)) {
    throw new BadRequestException('Import URL must target a public host');
  }
  await assertHostResolvesPublic(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMPORT_DOWNLOAD_TIMEOUT_MS);
  try {
    const res = await safeFetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'VewportBot/1.0 (+https://vewport.com)' },
    });
    if (!res.ok) {
      throw new BadRequestException(
        'Import source responded ' + res.status + ' ' + res.statusText,
      );
    }
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > IMPORT_DOWNLOAD_MAX_BYTES) {
      throw new BadRequestException('Import asset exceeds the 100 MB cap');
    }
    const buffer = await readCappedBytes(res, IMPORT_DOWNLOAD_MAX_BYTES);
    return {
      buffer,
      contentType: res.headers.get('content-type'),
    };
  } catch (error: unknown) {
    if (error instanceof BadRequestException) throw error;
    if ((error as { name?: string }).name === 'AbortError') {
      throw new BadRequestException('Import download timed out');
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new BadRequestException('Import download failed: ' + message);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Friendly default name for a stream asset — host plus first path segment
 * (e.g. "cdn.example.com/live"). Falls back to the truncated raw URL.
 */
function streamDisplayName(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const firstSeg = u.pathname.split('/').filter(Boolean)[0];
    const label = firstSeg ? host + '/' + firstSeg : host;
    return label.slice(0, 255);
  } catch {
    return url.slice(0, 255);
  }
}

function sanitizeFileName(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .slice(0, 512)
    .trim() || 'file';
}

function mediaSortValue(
  asset: MediaAsset,
  sortBy: MediaSortField,
): KeysetValue {
  switch (sortBy) {
    case 'name':
      return asset.fileName;
    case 'type':
      return asset.mediaType;
    case 'size':
      return asset.fileSize;
    case 'updatedAt':
      return asset.updatedAt.toISOString();
    case 'createdAt':
      return asset.createdAt.toISOString();
  }
}
