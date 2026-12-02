import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  MediaAssetStatus,
  MediaType,
  type OrgFont,
  type OrgFontFormat,
} from '@vewport/shared-types';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaService } from '../media.service';
import { MediaUrlSigner } from './media-url-signer.service';
import { fontFormatFromMime } from '../font-magic';

/**
 * Org brand fonts (ADR 179).
 *
 * Fonts are FONT-type media reusing the content-addressed blob model — there is
 * NO separate storage layer. This service is the thin org-fonts façade over
 * `MediaService`: it adds the family-name gate + the {@link OrgFont} projection
 * (family + env-selected delivery URL + container format) that the designer
 * picker and the player config consume.
 *
 * Org-WIDE, not per-uploader: a brand font is a shared org asset (like org
 * branding). The player config is org-scoped (no user), and a design authored
 * by one editor must deliver its font to the player regardless of who uploaded
 * it — so the list/read/delete here filter by org only, never by uploader.
 * Tenant isolation (Rule 6) is preserved: every query is `organizationId`-bound.
 */
@Injectable()
export class FontsService {
  private readonly logger = new Logger(FontsService.name);

  constructor(
    @InjectRepository(MediaAsset)
    private readonly mediaRepo: Repository<MediaAsset>,
    private readonly media: MediaService,
    private readonly signer: MediaUrlSigner,
  ) {}

  /**
   * List the org's usable brand fonts as {@link OrgFont}[]. Only READY,
   * bucket-backed FONT rows are returned — a font that failed magic-byte
   * validation (or is mid-upload) is never advertised to the designer or
   * delivered to a player. Org-wide (no uploader filter).
   */
  async listOrgFonts(orgId: string): Promise<OrgFont[]> {
    // Two arms, org FIRST: the org's own READY fonts, then the platform's
    // GLOBAL fonts (ADR 185, promoted by a SUPER_ADMIN). The `isGlobal` arm is
    // the ONE deliberate cross-tenant read in the fonts surface (SECURITY.md
    // I-37) — it is scoped to `isGlobal = true` (never a bare-org bypass).
    //
    // Since ADR 186 a global row normally lives in the reserved PLATFORM org (a
    // copy, so it survives deletion of the org it was promoted from), and the
    // promoting org keeps its own ordinary row — the family dedupe below
    // collapses that pair to one entry. The second arm's org filter is
    // deliberately absent; a legacy in-place global is covered by the same rule.
    const orgRows = await this.mediaRepo.find({
      where: {
        organizationId: orgId,
        mediaType: MediaType.FONT,
        status: MediaAssetStatus.READY,
      },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const globalRows = await this.mediaRepo.find({
      where: {
        isGlobal: true,
        mediaType: MediaType.FONT,
        status: MediaAssetStatus.READY,
      },
      order: { createdAt: 'DESC', id: 'DESC' },
    });

    const fonts: OrgFont[] = [];
    // Family-name dedupe with ORG PRECEDENCE: the renderer registers the first
    // FontFace per family and ignores later same-name faces, so an org's own
    // font of a given family must win over a global of the same name. Emitting
    // org rows first + skipping an already-seen family guarantees that (and
    // drops a global row whose source org IS this org — it appears once).
    const seenFamilies = new Set<string>();
    for (const row of [...orgRows, ...globalRows]) {
      const font = await this.toOrgFont(row);
      if (!font) continue;
      const key = font.family.trim().toLowerCase();
      if (seenFamilies.has(key)) continue;
      seenFamilies.add(key);
      fonts.push(font);
    }
    return fonts;
  }

  /**
   * Add a brand font: validate the family name + (via `MediaService.create`,
   * which owns the quota/blob/magic-byte checks) the container bytes, then
   * project the created row to an {@link OrgFont}. Throws 400 when the bytes are
   * not a valid font container (surfaced from `MediaService.create`).
   */
  async addFont(
    orgId: string,
    uploadedByUserId: string,
    file: Express.Multer.File,
    family: string,
  ): Promise<OrgFont> {
    const trimmed = typeof family === 'string' ? family.trim() : '';
    if (trimmed.length === 0) {
      throw new BadRequestException('A font family name is required');
    }
    // MediaService.create validates the FONT magic bytes synchronously (400 on a
    // non-font payload), enforces the org storage quota, stores the canonical
    // font MIME, and records `font_family`.
    const { asset } = await this.media.create(
      orgId,
      uploadedByUserId,
      file,
      undefined,
      trimmed,
    );
    const font = await this.toOrgFont(asset, trimmed);
    if (!font) {
      // Should never happen — create() guaranteed a FONT row with a storage key
      // and a canonical font MIME. Defensive: surface a clear server error path.
      throw new BadRequestException(
        'Uploaded file was accepted but could not be resolved as a font',
      );
    }
    this.logger.log(
      'Added org font "' + trimmed + '" (' + font.format + ', asset ' + asset.id +
        ') to org ' + orgId,
    );
    return font;
  }

  /**
   * Delete a brand font (org-wide). 404 when the id is not a FONT row in this
   * org — this endpoint must never delete a non-font asset. The underlying
   * `MediaService.remove` reaps the blob when the last reference goes.
   */
  async deleteFont(orgId: string, id: string): Promise<void> {
    // Org-scoped read with NO ownership filter (shared brand asset). findOne
    // 404s a foreign / missing id.
    const asset = await this.media.findOne(orgId, id);
    if (asset.mediaType !== MediaType.FONT) {
      // Same 404 semantics as a foreign id — never reveal that a non-font id
      // exists through the fonts endpoint, and never let it delete one.
      throw new BadRequestException('Media asset ' + id + ' is not a font');
    }
    if (asset.isGlobal) {
      // A LEGACY (pre-ADR-186) in-place promotion: this row IS the global font
      // every other org receives, so the org may not delete it — only a
      // SUPER_ADMIN can demote it (which makes it deletable again), or
      // re-promote it, which copies it to the platform org and clears this flag.
      //
      // Since ADR 186 a promotion no longer sets this on an org's own row — the
      // global font is an independent platform-owned COPY — so a font the org
      // uploaded and had promoted stays freely deletable here. That is the point
      // of the copy: the fleet no longer depends on this org's row.
      throw new BadRequestException(
        'Font ' + id + ' is a Vewport global font and cannot be removed here',
      );
    }
    await this.media.remove(orgId, id);
    this.logger.log('Deleted org font ' + id + ' from org ' + orgId);
  }

  /**
   * Project a FONT {@link MediaAsset} to an {@link OrgFont}, or null when it is
   * not deliverable (no bucket object, or an unrecognisable format). `url` is
   * signed through the shared {@link MediaUrlSigner}: in TOKEN mode a stable
   * `/m/<token>/<key>` gateway URL (immutable across payload refreshes), in dev
   * a short-lived presigned GET.
   */
  async toOrgFont(
    asset: MediaAsset,
    familyOverride?: string,
  ): Promise<OrgFont | null> {
    if (asset.mediaType !== MediaType.FONT) return null;
    if (!asset.storageKey) return null;
    const format = this.resolveFormat(asset);
    if (!format) return null;
    const family =
      (familyOverride && familyOverride.trim().length > 0
        ? familyOverride.trim()
        : asset.fontFamily && asset.fontFamily.trim().length > 0
          ? asset.fontFamily.trim()
          : deriveFamilyFromName(asset.originalName)) || 'Untitled Font';
    const url = await this.signer.signKey(asset.storageKey);
    return { id: asset.id, family, url, format };
  }

  /**
   * Container format from the stored canonical MIME, falling back to the file
   * extension (originalName then storageKey) for any legacy row whose MIME was
   * stored non-canonically.
   */
  private resolveFormat(asset: MediaAsset): OrgFontFormat | null {
    const fromMime = fontFormatFromMime(asset.mimeType);
    if (fromMime) return fromMime;
    const ext =
      extensionOf(asset.originalName) || extensionOf(asset.storageKey ?? '');
    if (ext === 'woff2' || ext === 'woff' || ext === 'ttf' || ext === 'otf') {
      return ext;
    }
    return null;
  }
}

/** Lowercased extension without the dot, or '' when the name carries none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Best-effort family from a filename: strip the extension, keep the stem. */
function deriveFamilyFromName(name: string): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return stem.trim();
}
