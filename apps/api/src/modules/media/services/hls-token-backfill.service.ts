import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsWhere, IsNull, MoreThan, Not, Repository } from 'typeorm';
import type { MediaRendition } from '@vewport/shared-types';
import { MEDIA_STORAGE } from '../../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../../workers/storage/media-storage.interface';
import { MediaAsset } from '../entities/media-asset.entity';
import { MediaContent } from '../entities/media-content.entity';
import {
  hasTokenHlsManifests,
  tokenizeMasterManifest,
  tokenizeVariantPlaylist,
} from '../hls-token-manifests';
import { hlsTokenManifestKey } from '../media-keys';
import { MediaTokenService } from './media-token.service';

/** Content type of every HLS playlist object (raw and twin alike). */
const HLS_CONTENT_TYPE = 'application/vnd.apple.mpegurl';

/** DB page size for the keyset candidate scans. */
const SCAN_PAGE_SIZE = 200;

/** Default number of unmarked assets one backfill call processes. */
const DEFAULT_BATCH_LIMIT = 50;

/** Outcome of one {@link HlsTokenBackfillService.backfill} run. */
export interface HlsTokenBackfillResult {
  /** Unmarked candidates this run attempted (≤ the requested limit). */
  examined: number;
  /** Candidates whose full twin set was authored AND marker persisted. */
  authored: number;
  /** Already-marked (or rendition-less) rows seen during the scan — the idempotent skip. */
  skipped: number;
  /** Candidates that failed mid-authoring and were left UNMARKED. */
  failed: number;
  /** Unmarked candidates still waiting after this run (loop until 0). */
  remaining: number;
  /** True when the run only counted — no puts, no row updates. */
  dryRun: boolean;
}

/**
 * One candidate for twin authoring, normalized across the two storage models:
 *
 *  - `blob`   — a `media_contents` row (canonical); its marker persist must
 *               ALSO sync the denormalized copy onto every `media_assets`
 *               entry linking the blob (the writeDerived dual-write).
 *  - `legacy` — a pre-RFC `media_assets` row with `content_id IS NULL`; the
 *               single entry row is both canonical and only copy.
 */
interface BackfillCandidate {
  kind: 'blob' | 'legacy';
  id: string;
  organizationId: string;
  hlsManifestKey: string;
  renditions: MediaRendition[];
}

/**
 * Stabilization 3.3 follow-up — admin-triggered, idempotent sweep that authors
 * the missing `-token.m3u8` HLS manifest twins for LEGACY assets (transcoded
 * before the twins shipped, or whose transcode-time twin authoring failed), so
 * the whole video fleet streams manifests from the edge-cached `/m/` path
 * instead of the live API-rewrite fallback.
 *
 * Mirrors `MediaProcessor.authorTokenManifests` exactly — same pure tokenize
 * transforms, same deterministic `hlsTokenManifestKey` twin keys, same
 * ALL-OR-NOTHING `tokenPlaylistKey` marker contract (rung twins upload BEFORE
 * the master twin; the marker persists only after EVERY put succeeded, so a
 * partial failure leaves the asset unmarked and fully playable through the
 * live-rewrite path, and partially-uploaded twins are unreachable + reaped
 * with the blob by the GC sweep). The only difference: the processor has the
 * playlist text in memory; the sweep reads the RAW manifests back from
 * storage first.
 *
 * Idempotent by construction: the candidate scans filter on
 * {@link hasTokenHlsManifests}, so marked assets are never re-touched, and
 * re-running an interrupted batch re-authors byte-identical twins (token URLs
 * are a pure function of key + secret) — overwriting is harmless.
 *
 * Deliberately NOT the `MEDIA_URL_SECRET`-rotation re-author tool: rotation
 * needs a force mode that re-authors MARKED assets too (plus an edge purge of
 * the old `/m/` twin URLs) — see `docs/EXTERNAL_PREREQS.md` §9. Deliberately
 * NO timer either (unlike {@link BlobGcSweepService}): this is a one-shot
 * maintenance op driven from the admin console, batched so the operator loops
 * on `remaining` until it hits 0.
 */
@Injectable()
export class HlsTokenBackfillService {
  private readonly logger = new Logger(HlsTokenBackfillService.name);
  private running = false;

  constructor(
    @InjectRepository(MediaContent)
    private readonly mediaContentRepo: Repository<MediaContent>,
    @InjectRepository(MediaAsset)
    private readonly mediaAssetRepo: Repository<MediaAsset>,
    @Inject(MEDIA_STORAGE)
    private readonly storage: MediaStorage,
    private readonly mediaToken: MediaTokenService,
  ) {}

  /**
   * Run one backfill batch: scan for transcode-succeeded HLS assets without
   * the `tokenPlaylistKey` markers (blob-backed `media_contents` first, then
   * legacy `content_id IS NULL` `media_assets`), author each one's full twin
   * set, and persist the markers. Per-candidate failures are isolated — one
   * bad asset logs, counts as `failed`, and never aborts the batch.
   *
   * @throws BadRequestException when `MEDIA_DELIVERY=token` is not enabled —
   *   twins would embed URLs no gateway validates.
   * @throws ConflictException when another backfill run is still in flight.
   */
  async backfill(
    options: { limit?: number; dryRun?: boolean } = {},
  ): Promise<HlsTokenBackfillResult> {
    if (!this.mediaToken.isEnabled()) {
      throw new BadRequestException(
        'MEDIA_DELIVERY=token is not enabled — there is no token gateway to author twins for.',
      );
    }
    if (this.running) {
      throw new ConflictException(
        'An HLS token-twin backfill run is already in progress — retry after it finishes.',
      );
    }
    this.running = true;

    const limit = options.limit ?? DEFAULT_BATCH_LIMIT;
    const dryRun = options.dryRun === true;

    try {
      const { candidates, skipped } = await this.collectCandidates(limit);

      let authored = 0;
      let failed = 0;

      for (const candidate of candidates) {
        if (dryRun) {
          continue;
        }
        try {
          await this.authorTwinsFor(candidate);
          await this.persistMarkers(candidate);
          authored += 1;
          this.logger.log(
            'HLS token twins backfilled for ' +
              candidate.kind +
              ' ' +
              candidate.id +
              ' (org ' +
              candidate.organizationId +
              ', ' +
              String(candidate.renditions.length) +
              ' rung twin(s) + master)',
          );
        } catch (error: unknown) {
          // Isolated per-candidate failure: the asset stays UNMARKED, keeps
          // its live-rewrite fallback, and the batch continues — exactly the
          // worker's non-fatal twin-authoring contract.
          const err = error instanceof Error ? error : new Error(String(error));
          failed += 1;
          this.logger.warn(
            'HLS token-twin backfill failed for ' +
              candidate.kind +
              ' ' +
              candidate.id +
              ' (left unmarked, live-rewrite fallback intact): ' +
              err.message,
          );
        }
      }

      const remaining = await this.countUnmarked();
      const result: HlsTokenBackfillResult = {
        examined: candidates.length,
        authored,
        skipped,
        failed,
        remaining,
        dryRun,
      };
      this.logger.log(
        'HLS token-twin backfill run complete: ' +
          JSON.stringify(result),
      );
      return result;
    } finally {
      this.running = false;
    }
  }

  /**
   * Keyset-scan both candidate sources in a stable order (blobs, then legacy
   * entries; each ordered by id) and collect up to `budget` UNMARKED
   * candidates. Marked / rendition-less rows count as `skipped`. The marker
   * filter is the same {@link hasTokenHlsManifests} check the delivery seam
   * uses, so scan and playback can never disagree about who is legacy.
   */
  private async collectCandidates(
    budget: number,
  ): Promise<{ candidates: BackfillCandidate[]; skipped: number }> {
    const candidates: BackfillCandidate[] = [];
    let skipped = 0;

    for await (const candidate of this.scanAll()) {
      if (candidate === 'skip') {
        skipped += 1;
        continue;
      }
      candidates.push(candidate);
      if (candidates.length >= budget) break;
    }
    return { candidates, skipped };
  }

  /** Count every still-unmarked candidate across both sources. */
  private async countUnmarked(): Promise<number> {
    let remaining = 0;
    for await (const candidate of this.scanAll()) {
      if (candidate !== 'skip') remaining += 1;
    }
    return remaining;
  }

  /**
   * Async stream over BOTH candidate scans: yields an unmarked
   * {@link BackfillCandidate} per eligible row, or the literal `'skip'` for a
   * scanned row that is already marked (or has no renditions). Rows must have
   * `transcode_status='succeeded'` and a non-null `hls_manifest_key`; the
   * jsonb marker check runs in JS on the page (cheap — no S3 probe).
   */
  private async *scanAll(): AsyncGenerator<BackfillCandidate | 'skip'> {
    // Scan A — blob-backed assets (canonical media_contents rows).
    let afterId: string | null = null;
    for (;;) {
      const where: FindOptionsWhere<MediaContent> = {
        transcodeStatus: 'succeeded',
        hlsManifestKey: Not(IsNull()),
        ...(afterId !== null ? { id: MoreThan(afterId) } : {}),
      };
      const page = await this.mediaContentRepo.find({
        where,
        order: { id: 'ASC' },
        take: SCAN_PAGE_SIZE,
      });
      for (const row of page) {
        yield this.toCandidate('blob', row.id, row.organizationId, row.hlsManifestKey, row.renditions);
      }
      if (page.length < SCAN_PAGE_SIZE) break;
      afterId = page[page.length - 1]!.id;
    }

    // Scan B — legacy pre-RFC entries (no content blob; the single
    // media_assets row is canonical).
    afterId = null;
    for (;;) {
      const where: FindOptionsWhere<MediaAsset> = {
        contentId: IsNull(),
        transcodeStatus: 'succeeded',
        hlsManifestKey: Not(IsNull()),
        ...(afterId !== null ? { id: MoreThan(afterId) } : {}),
      };
      const page = await this.mediaAssetRepo.find({
        where,
        order: { id: 'ASC' },
        take: SCAN_PAGE_SIZE,
      });
      for (const row of page) {
        yield this.toCandidate('legacy', row.id, row.organizationId, row.hlsManifestKey, row.renditions);
      }
      if (page.length < SCAN_PAGE_SIZE) break;
      afterId = page[page.length - 1]!.id;
    }
  }

  /** Classify one scanned row: an unmarked candidate, or `'skip'`. */
  private toCandidate(
    kind: BackfillCandidate['kind'],
    id: string,
    organizationId: string,
    hlsManifestKey: string | null,
    renditions: MediaRendition[] | null,
  ): BackfillCandidate | 'skip' {
    if (
      hlsManifestKey === null ||
      !Array.isArray(renditions) ||
      renditions.length === 0 ||
      hasTokenHlsManifests(renditions)
    ) {
      return 'skip';
    }
    return { kind, id, organizationId, hlsManifestKey, renditions };
  }

  /**
   * Author the full twin set for one asset: every rung twin FIRST (a fetched
   * master must always resolve its variants), then the master twin. Raw
   * manifest text is read back from storage; the rewrites are the same pure
   * transforms the media worker uses, so the output is byte-identical to a
   * transcode-time authoring. Throws on any read/put failure — the caller
   * counts the asset as failed and leaves it UNMARKED.
   */
  private async authorTwinsFor(candidate: BackfillCandidate): Promise<void> {
    const tokenUrlFor = (key: string): string => this.mediaToken.tokenUrl(key);

    for (const rendition of candidate.renditions) {
      const raw = (await this.storage.getObject(rendition.playlistKey)).toString('utf-8');
      const twinText = tokenizeVariantPlaylist(raw, rendition.playlistKey, tokenUrlFor);
      await this.storage.putObjectStream(
        hlsTokenManifestKey(rendition.playlistKey),
        twinText,
        HLS_CONTENT_TYPE,
      );
    }

    const masterRaw = (await this.storage.getObject(candidate.hlsManifestKey)).toString('utf-8');
    const masterTwinText = tokenizeMasterManifest(
      masterRaw,
      candidate.hlsManifestKey,
      tokenUrlFor,
    );
    await this.storage.putObjectStream(
      hlsTokenManifestKey(candidate.hlsManifestKey),
      masterTwinText,
      HLS_CONTENT_TYPE,
    );
  }

  /**
   * Persist the all-or-nothing `tokenPlaylistKey` markers AFTER every twin
   * put succeeded. Blob-backed: the canonical `media_contents` row AND the
   * denormalized copy on every linked `media_assets` entry (the writeDerived
   * dual-write); legacy: the single entry row. Every WHERE carries the row's
   * own `organizationId` (Rule 6 — a bug can never stamp another org's rows)
   * AND re-checks `transcode_status='succeeded'`, so a concurrent reprocess
   * that reset the row can never have stale renditions resurrected onto it.
   */
  private async persistMarkers(candidate: BackfillCandidate): Promise<void> {
    const marked = candidate.renditions.map((r) => ({
      ...r,
      tokenPlaylistKey: hlsTokenManifestKey(r.playlistKey),
    }));

    if (candidate.kind === 'blob') {
      await this.mediaContentRepo.update(
        {
          id: candidate.id,
          organizationId: candidate.organizationId,
          transcodeStatus: 'succeeded',
        },
        { renditions: marked },
      );
      await this.mediaAssetRepo.update(
        {
          contentId: candidate.id,
          organizationId: candidate.organizationId,
          transcodeStatus: 'succeeded',
        },
        { renditions: marked },
      );
      return;
    }

    await this.mediaAssetRepo.update(
      {
        id: candidate.id,
        organizationId: candidate.organizationId,
        transcodeStatus: 'succeeded',
      },
      { renditions: marked },
    );
  }
}
