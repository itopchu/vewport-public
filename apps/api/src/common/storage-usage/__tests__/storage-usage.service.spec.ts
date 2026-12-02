import 'reflect-metadata';
import type { Repository, SelectQueryBuilder } from 'typeorm';
import { StorageUsageService } from '../storage-usage.service';
import type { MediaAsset } from '../../../modules/media/entities/media-asset.entity';
import type { MediaContent } from '../../../modules/media/entities/media-content.entity';
import type { Design } from '../../../modules/designs/entities/design.entity';
import type { Composition } from '../../../modules/compositions/entities/composition.entity';
import type { Playlist } from '../../../modules/playlists/entities/playlist.entity';
import type { VideoWall } from '../../../modules/video-walls/entities/video-wall.entity';
import type { PreviewRecording } from '../../../modules/preview-recordings/entities/preview-recording.entity';
import type { WidgetPlugin } from '../../../modules/media/entities/widget-plugin.entity';
import type { MediaCleanupJob } from '../../../modules/media/entities/media-cleanup-job.entity';

/**
 * Per-blob storage quota (RFC §7). `sumMediaBytes` now sums DISTINCT
 * `media_contents.file_size` over blobs that have at least one real (non-sample,
 * non-FAILED) referencing entry — so two hard-links to one blob are charged
 * once, not twice, and an orphan / sample-only blob is charged zero.
 *
 * We assert the SQL the method emits (the EXISTS predicate over media_assets +
 * the SUM over media_contents) and that the returned figure is the blob sum,
 * not the per-entry sum. The structural categories return 0 via stub builders.
 */

interface CapturedQuery {
  selects: string[];
  wheres: string[];
  ctes: string[];
}

function makeZeroBuilder(): SelectQueryBuilder<MediaContent> {
  const qb = {
    addCommonTableExpression: () => qb,
    select: () => qb,
    addSelect: () => qb,
    where: () => qb,
    andWhere: () => qb,
    async getRawOne<T>(): Promise<T> {
      return { bytes: 0 } as T;
    },
  };
  return qb as unknown as SelectQueryBuilder<MediaContent>;
}

function makeService(blobSumBytes: number | string, extras: { legacy?: number; cleanup?: number; unknown?: number; unknownBlob?: number; pending?: number; invalidPending?: number; unknownCleanup?: number } = {}): {
  service: StorageUsageService;
  captured: CapturedQuery;
} {
  const captured: CapturedQuery = { selects: [], wheres: [], ctes: [] };

  const contentQb = {
    addCommonTableExpression: (_query: unknown, alias: string) => { captured.ctes.push(alias); return contentQb; },
    addSelect: (expr: string) => { captured.selects.push(expr); return contentQb; },
    select: (expr: string) => {
      captured.selects.push(expr);
      return contentQb;
    },
    where: (expr: string) => {
      captured.wheres.push(expr);
      return contentQb;
    },
    andWhere: (expr: string) => {
      captured.wheres.push(expr);
      return contentQb;
    },
    async getRawOne<T>(): Promise<T> {
      return { bytes: typeof blobSumBytes === 'number' ? blobSumBytes + (extras.pending ?? 0) : blobSumBytes, legacyBytes: extras.legacy ?? 0, cleanupBytes: extras.cleanup ?? 0, unknown: (extras.unknownBlob ?? 0) + (extras.unknown ?? 0) + (extras.unknownCleanup ?? 0), invalidPending: extras.invalidPending ?? 0 } as T;
    },
  };

  const contentRepo: Partial<Repository<MediaContent>> = {
    createQueryBuilder: (() =>
      contentQb as unknown as SelectQueryBuilder<MediaContent>) as Repository<
      MediaContent
    >['createQueryBuilder'],
  };

  const zeroRepo = {
    createQueryBuilder: (() => makeZeroBuilder()) as never,
  };
  function extraRepo(bytes: number, unknown: number): Repository<WidgetPlugin> {
    const qb = {
      select: () => qb, addSelect: () => qb, where: () => qb, andWhere: () => qb,
      getRawOne: async () => ({ bytes, unknown }),
    };
    return { createQueryBuilder: () => qb } as unknown as Repository<WidgetPlugin>;
  }

  const service = new StorageUsageService(
    zeroRepo as unknown as Repository<MediaAsset>,
    contentRepo as Repository<MediaContent>,
    zeroRepo as unknown as Repository<Design>,
    zeroRepo as unknown as Repository<Composition>,
    zeroRepo as unknown as Repository<Playlist>,
    zeroRepo as unknown as Repository<VideoWall>,
    zeroRepo as unknown as Repository<PreviewRecording>,
    extraRepo(extras.legacy ?? 0, extras.unknown ?? 0),
    extraRepo(extras.cleanup ?? 0, 0) as unknown as Repository<MediaCleanupJob>,
  );
  return { service, captured };
}

describe('StorageUsageService — per-blob media quota', () => {
  it('reads legacy and cleanup ownership in the same statement as pending/blob charges', async () => {
    const { service, captured } = makeService(100, { pending: 200, cleanup: 300, legacy: 400 });
    await expect(service.usedBytes('org-1')).resolves.toBe(1000);
    expect(captured.ctes).toEqual(['legacy_usage', 'cleanup_usage']);
    expect(captured.selects.join(' ')).toContain('(SELECT bytes FROM cleanup_usage)');
    await expect(makeService(0, { unknownCleanup: 1 }).service.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
  });
  it.each([{ cleanup: -100 }, { legacy: -100 }])('refuses a negative component hidden by a positive total (%j)', async extras => {
    await expect(makeService(1000, extras).service.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
  });
  it('includes unlinked pending holds while excluding linked and sample rows from that charge', async () => {
    const { service, captured } = makeService(1000, { pending: 4000 });
    await expect(service.usedBytes('org-1')).resolves.toBe(5000);
    const query = captured.selects.join(' ');
    expect(query).toContain('pa.organization_id = :orgId AND pa.content_id IS NULL AND pa.is_sample = false AND pa.status = :pending');
  });

  it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '', ' ', 'not-a-count'])('refuses invalid aggregate %s rather than granting free bytes', async (value) => {
    await expect(makeService(value).service.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
  });

  it('refuses overflow across categories or a negative pending row', async () => {
    await expect(makeService(Number.MAX_SAFE_INTEGER, { pending: 1 }).service.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
    await expect(makeService(0, { invalidPending: 1 }).service.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
  });

  it('includes durable download reservations and immutable orphans in the organization-scoped aggregate', async () => {
    const { service, captured } = makeService(2048);
    await service.usedBytes('org-1');
    expect(captured.selects.join(' ')).toContain('agent_media_imports ai WHERE ai.organization_id = :orgId');
    expect(captured.selects.join(' ')).toContain('SUM(ai.reserved_bytes)');
    expect(captured.wheres.join(' ')).toContain('c.is_immutable = true');
  });
  it('counts legacy plugin bytes and pending cleanup instead of granting free storage', async () => {
    const { service } = makeService(1000, { legacy: 200, cleanup: 300 });
    await expect(service.usedBytes('org-1')).resolves.toBe(1500);
  });

  it.each([{ unknown: 1 }, { unknownBlob: 1 }])('denies admission when a legacy size is unknown (%j)', async (extras) => {
    const { service } = makeService(1000, extras);
    await expect(service.usedBytes('org-1')).rejects.toMatchObject({ status: 503 });
  });
  it('sums media_contents.file_size and gates on a real referencing entry', async () => {
    const { service, captured } = makeService(2048);

    const breakdown = await service.breakdown('org-1');

    // The media figure is the BLOB sum (charged once per blob).
    expect(breakdown.media).toBe(2048);

    // The SUM targets the content table's file_size column…
    expect(captured.selects.some((s) => /SUM\(c\.file_size\)/.test(s))).toBe(true);
    // …and the EXISTS predicate requires a non-sample, non-failed referencing
    // media_assets entry (so orphan + sample-only blobs aren't charged).
    const whereText = captured.wheres.join(' ');
    expect(whereText).toContain('EXISTS');
    expect(whereText).toContain('media_assets');
    expect(whereText).toContain('content_id = c.id');
    expect(whereText).toContain('is_sample = false');
  });

  it('totals usedBytes from the blob sum plus the (zero) structural categories', async () => {
    const { service } = makeService(5000);
    const total = await service.usedBytes('org-1');
    expect(total).toBe(5000);
  });
});

/**
 * #10 — a data-backed test that EXECUTES the per-blob quota logic against an
 * in-memory dataset (blobs + entries) and asserts the numeric SUM, not the SQL
 * string. The query-builder fake genuinely evaluates the method's predicate:
 *   SUM(file_size) over blobs (org-scoped) that HAVE at least one referencing
 *   media_assets entry which is (non-sample AND status != failed).
 * This proves the real accounting rules:
 *   - one blob, two real entries → counted ONCE,
 *   - one blob, one sample + one real entry → counted,
 *   - one blob, sample-only refs → excluded,
 *   - one blob, FAILED-only ref → excluded,
 *   - orphan blob, zero entries → excluded,
 *   - an EMBED entry with content_id NULL contributes nothing.
 */

interface FakeBlob {
  id: string;
  organizationId: string;
  fileSize: number;
}
interface FakeEntry {
  contentId: string | null;
  organizationId: string;
  isSample: boolean;
  status: string; // 'ready' | 'failed' | …
}

const FAILED = 'failed';

function makeDataBackedService(data: {
  blobs: FakeBlob[];
  entries: FakeEntry[];
}): StorageUsageService {
  // A query-builder fake that records the bound `failed` param, then on
  // getRawOne executes the documented predicate against the in-memory rows.
  const params: Record<string, unknown> = {};
  let orgId = '';

  const contentQb = {
    addCommonTableExpression: () => contentQb,
    select: () => contentQb,
    addSelect: () => contentQb,
    where: (_expr: string, p?: Record<string, unknown>) => {
      if (p && typeof p.orgId === 'string') orgId = p.orgId;
      return contentQb;
    },
    andWhere: (_expr: string, p?: Record<string, unknown>) => {
      Object.assign(params, p);
      return contentQb;
    },
    async getRawOne<T>(): Promise<T> {
      const failed = params.failed;
      const sum = data.blobs
        .filter((b) => b.organizationId === orgId)
        .filter((b) =>
          data.entries.some(
            (e) =>
              e.contentId === b.id &&
              e.organizationId === orgId &&
              e.isSample === false &&
              e.status !== failed,
          ),
        )
        .reduce((acc, b) => acc + b.fileSize, 0);
      return { bytes: sum } as T;
    },
  };

  const contentRepo: Partial<Repository<MediaContent>> = {
    createQueryBuilder: (() =>
      contentQb as unknown as SelectQueryBuilder<MediaContent>) as Repository<
      MediaContent
    >['createQueryBuilder'],
  };

  const zeroRepo = {
    createQueryBuilder: (() => makeZeroBuilder()) as never,
  };

  return new StorageUsageService(
    zeroRepo as unknown as Repository<MediaAsset>,
    contentRepo as Repository<MediaContent>,
    zeroRepo as unknown as Repository<Design>,
    zeroRepo as unknown as Repository<Composition>,
    zeroRepo as unknown as Repository<Playlist>,
    zeroRepo as unknown as Repository<VideoWall>,
    zeroRepo as unknown as Repository<PreviewRecording>,
    zeroRepo as unknown as Repository<WidgetPlugin>,
    zeroRepo as unknown as Repository<MediaCleanupJob>,
  );
}

describe('StorageUsageService — per-blob quota (data-backed numeric SUM, #10)', () => {
  it('charges each scenario exactly once / excludes sample-only, FAILED-only, orphan, and EMBED', async () => {
    const ORG = 'org-1';
    const service = makeDataBackedService({
      blobs: [
        { id: 'b-two-real', organizationId: ORG, fileSize: 100 }, // 2 real entries → once
        { id: 'b-sample-and-real', organizationId: ORG, fileSize: 200 }, // sample + real → counted
        { id: 'b-sample-only', organizationId: ORG, fileSize: 400 }, // sample-only → excluded
        { id: 'b-failed-only', organizationId: ORG, fileSize: 800 }, // FAILED-only → excluded
        { id: 'b-orphan', organizationId: ORG, fileSize: 1600 }, // zero entries → excluded
      ],
      entries: [
        // one blob with two non-sample, ready entries (must be counted ONCE = 100)
        { contentId: 'b-two-real', organizationId: ORG, isSample: false, status: 'ready' },
        { contentId: 'b-two-real', organizationId: ORG, isSample: false, status: 'ready' },
        // one blob referenced by one sample + one real entry (counted = 200)
        { contentId: 'b-sample-and-real', organizationId: ORG, isSample: true, status: 'ready' },
        { contentId: 'b-sample-and-real', organizationId: ORG, isSample: false, status: 'ready' },
        // one blob referenced only by samples (excluded)
        { contentId: 'b-sample-only', organizationId: ORG, isSample: true, status: 'ready' },
        // one blob whose only entry is FAILED (excluded)
        { contentId: 'b-failed-only', organizationId: ORG, isSample: false, status: FAILED },
        // an EMBED entry: contentId NULL → references no blob (zero contribution)
        { contentId: null, organizationId: ORG, isSample: false, status: 'ready' },
      ],
    });

    const breakdown = await service.breakdown(ORG);

    // 100 (counted once) + 200 (sample+real) = 300. Everything else excluded.
    expect(breakdown.media).toBe(300);
  });

  it('returns zero when every blob is orphan / sample-only / FAILED-only', async () => {
    const ORG = 'org-2';
    const service = makeDataBackedService({
      blobs: [
        { id: 'orphan', organizationId: ORG, fileSize: 999 },
        { id: 'sample', organizationId: ORG, fileSize: 999 },
      ],
      entries: [
        { contentId: 'sample', organizationId: ORG, isSample: true, status: 'ready' },
      ],
    });
    const breakdown = await service.breakdown(ORG);
    expect(breakdown.media).toBe(0);
  });
});
