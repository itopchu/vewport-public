import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SCREEN_SNAPSHOT_MAX_BYTES, type SnapshotCommitResult, type SnapshotUploadUrlBundle } from '@vewport/shared-types';
import { Screen } from '../screens/entities/screen.entity';
import { MediaUrlSigner } from '../media/services/media-url-signer.service';
import { MEDIA_STORAGE } from '../../workers/storage/media-storage.token';
import type { MediaStorage } from '../../workers/storage/media-storage.interface';
import { SnapshotState } from './dto/snapshot-state.enum';

// The signature binds the validated exact size, never this maximum as a length.
const SNAPSHOT_MAX_BYTES = SCREEN_SNAPSHOT_MAX_BYTES;
const SNAPSHOT_CONTENT_TYPE = 'image/jpeg';
const SNAPSHOT_UPLOAD_TTL_SECONDS = 60; // signature only valid for the immediate upload
export const SNAPSHOT_READ_TTL_SECONDS = 300; // 5 min — dashboard refreshes via signed-URL hook
// "Stale" threshold for derived `state` exposed via screen GET. Beyond
// this the dashboard dims the image and shows "Last frame · N min ago".
const SNAPSHOT_STALE_THRESHOLD_MS = 5 * 60 * 1000;
// Player-side rate-limit. Allow a small burst so the on-content-change
// commit and the regular 60s tick don't collide on the limit.
const COMMIT_MIN_INTERVAL_MS = 25_000;
// Upper bound on the number of signed read URLs minted for a single
// screens-LIST page (hydrateMany). Caps the per-request work so a large org's
// list doesn't fan out into an N-signature storm; rows past the cap still
// carry their real `state` but a null `signedUrl` (the dashboard refreshes
// the visible ones on demand). A page rarely renders more rows than this.
const LIST_HYDRATE_SIGN_CAP = 60;

export type { SnapshotCommitResult, SnapshotUploadUrlBundle } from '@vewport/shared-types';

export type HydratedSnapshotState =
  | 'available'
  | 'stale'
  | 'unavailable_iframe'
  | 'unavailable_cors'
  | 'none';

export interface HydratedSnapshot {
  signedUrl: string | null;
  updatedAt: string | null;
  state: HydratedSnapshotState;
}

@Injectable()
export class ScreenSnapshotsService {
  private readonly logger = new Logger(ScreenSnapshotsService.name);

  // Per-screen monotonic last-commit timestamp for the soft rate limit.
  // Kept in-memory — fine because uploads are per-screen serialized
  // (the player is the only writer for its own screen) and the global
  // throttler still gates the overall request volume.
  private readonly lastCommitAt = new Map<string, number>();

  constructor(
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
    private readonly urlSigner: MediaUrlSigner,
    @Inject(MEDIA_STORAGE) private readonly storage: MediaStorage,
  ) {}

  /**
   * Mint a short-lived signed PUT URL the player can use to upload the
   * encoded JPEG. The key is server-derived from the screen's id +
   * organization id — the player never picks where its frames land,
   * so a compromised player token cannot smear another screen's slot.
   */
  async issueUploadUrl(screen: Screen, byteSize: number): Promise<SnapshotUploadUrlBundle> {
    if (!Number.isSafeInteger(byteSize) || byteSize < 1) {
      throw new BadRequestException('Snapshot byteSize must be a positive safe integer');
    }
    if (byteSize > SNAPSHOT_MAX_BYTES) {
      throw new PayloadTooLargeException('Snapshot byteSize exceeds the upload bound');
    }
    const key = this.snapshotKeyFor(screen);
    // The player has already encoded the JPEG. Sign its exact size before
    // object I/O so the storage server refuses larger bodies independently
    // of whether the player ever calls commit. The URL can be replayed until
    // expiry; this does not make it a single-use or aggregate cost control.
    const url = await this.storage.getPresignedUploadUrl(
      key,
      SNAPSHOT_CONTENT_TYPE,
      byteSize,
      SNAPSHOT_UPLOAD_TTL_SECONDS,
    );
    const expiresAt = new Date(Date.now() + SNAPSHOT_UPLOAD_TTL_SECONDS * 1000).toISOString();
    this.logger.log('Snapshot upload authorized for screen ' + screen.id + ' bytes=' + byteSize);
    return {
      uploadUrl: url,
      key,
      contentType: SNAPSHOT_CONTENT_TYPE,
      maxBytes: SNAPSHOT_MAX_BYTES,
      expiresAt,
    };
  }

  /**
   * Confirm an upload landed and persist the new metadata. Idempotent
   * on `contentHash`: an identical hash short-circuits without touching
   * the row so dashboards aren't invalidated for a no-op frame.
   */
  async commit(
    screen: Screen,
    args: { contentHash: string; byteSize: number; state: SnapshotState },
  ): Promise<SnapshotCommitResult> {
    // Soft per-screen rate-limit. Cheaper than @nestjs/throttler here
    // because we need a per-screen bucket, not per-IP.
    const now = Date.now();
    const last = this.lastCommitAt.get(screen.id) ?? 0;
    if (now - last < COMMIT_MIN_INTERVAL_MS) {
      const retryAfterMs = COMMIT_MIN_INTERVAL_MS - (now - last);
      throw new ConflictException(
        'Snapshot committed too recently — retry after ' + Math.ceil(retryAfterMs / 1000) + 's',
      );
    }

    if (args.byteSize > SNAPSHOT_MAX_BYTES) {
      throw new PayloadTooLargeException(
        'byteSize ' + args.byteSize + ' exceeds cap ' + SNAPSHOT_MAX_BYTES,
      );
    }

    const key = this.snapshotKeyFor(screen);

    // For the `available` path, verify the bytes actually landed at the
    // expected key with the expected size — protects against the player
    // claiming a commit without ever PUTting (which would leave the
    // dashboard pointing at a stale or non-existent object).
    if (args.state === SnapshotState.AVAILABLE) {
      const head = await this.storage.headObject(key);
      if (!head) {
        throw new BadRequestException(
          'Commit refused: no object found at ' + key + ' — upload first',
        );
      }
      if (head.contentLength > SNAPSHOT_MAX_BYTES) {
        throw new PayloadTooLargeException(
          'Uploaded object size ' + head.contentLength + ' exceeds cap ' + SNAPSHOT_MAX_BYTES,
        );
      }
      // Tolerant on the size match: S3/MinIO can occasionally report a
      // slightly different content-length than what the client claims
      // (transfer encoding artifacts). 5% drift is fine; anything wider
      // smells like the player is lying.
      if (Math.abs(head.contentLength - args.byteSize) > Math.max(512, args.byteSize * 0.05)) {
        throw new BadRequestException(
          'Reported byteSize ' + args.byteSize + ' diverges from stored ' + head.contentLength,
        );
      }
    }

    // Dedup gate — identical hash = same frame, skip the DB update so
    // React Query doesn't re-fetch the screen for a no-op.
    if (args.state === SnapshotState.AVAILABLE && screen.snapshotContentHash === args.contentHash) {
      this.lastCommitAt.set(screen.id, now);
      return {
        skipped: true,
        updatedAt: screen.snapshotUpdatedAt
          ? screen.snapshotUpdatedAt.toISOString()
          : new Date(now).toISOString(),
      };
    }

    const updatedAt = new Date(now);
    await this.screenRepo.update(
      { id: screen.id, organizationId: screen.organizationId },
      {
        snapshotKey: args.state === SnapshotState.AVAILABLE ? key : null,
        snapshotUpdatedAt: updatedAt,
        snapshotContentHash: args.state === SnapshotState.AVAILABLE ? args.contentHash : null,
        snapshotState: args.state,
      },
    );
    this.lastCommitAt.set(screen.id, now);
    this.logger.log(
      'Snapshot committed for screen ' + screen.id + ' state=' + args.state +
        (args.state === SnapshotState.AVAILABLE ? ' bytes=' + args.byteSize : ''),
    );
    return { skipped: false, updatedAt: updatedAt.toISOString() };
  }

  /**
   * Build the response block surfaced on `GET /v1/screens/:id`. Short-
   * TTL signed read URL only minted when we have a key.
   */
  async hydrate(screen: Screen): Promise<HydratedSnapshot> {
    if (!screen.snapshotState || screen.snapshotState === null) {
      return { signedUrl: null, updatedAt: null, state: 'none' };
    }
    if (
      screen.snapshotState === SnapshotState.UNAVAILABLE_IFRAME ||
      screen.snapshotState === SnapshotState.UNAVAILABLE_CORS
    ) {
      return {
        signedUrl: null,
        updatedAt: screen.snapshotUpdatedAt ? screen.snapshotUpdatedAt.toISOString() : null,
        state: screen.snapshotState,
      };
    }
    if (!screen.snapshotKey) {
      return { signedUrl: null, updatedAt: null, state: 'none' };
    }
    const signedUrl = await this.urlSigner
      .signKey(screen.snapshotKey, SNAPSHOT_READ_TTL_SECONDS)
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn('Snapshot sign failed for screen ' + screen.id + ': ' + msg);
        return null;
      });
    const updatedAt = screen.snapshotUpdatedAt ? screen.snapshotUpdatedAt.toISOString() : null;
    const isStale = screen.snapshotUpdatedAt
      ? Date.now() - screen.snapshotUpdatedAt.getTime() > SNAPSHOT_STALE_THRESHOLD_MS
      : true;
    return {
      signedUrl,
      updatedAt,
      state: isStale ? 'stale' : 'available',
    };
  }

  /**
   * Batch variant of {@link hydrate} for the screens LIST path. Returns a
   * `Map<screenId, HydratedSnapshot>` covering exactly the input screens.
   *
   * To avoid an N-signed-URL storm on a large org, only rows that hold a
   * real committed frame (`snapshotState === 'available'`) get a signed read
   * URL minted — and only the first {@link LIST_HYDRATE_SIGN_CAP} of those.
   * Every other row (no snapshot, `unavailable_*`, or beyond the cap) resolves
   * to a no-signature block: `none` when there's nothing to show, or the
   * `unavailable_*` / `stale` state with `signedUrl: null` so the dashboard
   * still renders the icon fallback. The single shared `urlSigner` is reused
   * across the batch.
   */
  async hydrateMany(screens: Screen[]): Promise<Map<string, HydratedSnapshot>> {
    const out = new Map<string, HydratedSnapshot>();
    let signed = 0;
    for (const screen of screens) {
      // No committed frame at all (or an explicit unavailable state) → derive
      // the block WITHOUT signing. Mirrors the head of hydrate().
      if (!screen.snapshotState) {
        out.set(screen.id, { signedUrl: null, updatedAt: null, state: 'none' });
        continue;
      }
      if (
        screen.snapshotState === SnapshotState.UNAVAILABLE_IFRAME ||
        screen.snapshotState === SnapshotState.UNAVAILABLE_CORS
      ) {
        out.set(screen.id, {
          signedUrl: null,
          updatedAt: screen.snapshotUpdatedAt ? screen.snapshotUpdatedAt.toISOString() : null,
          state: screen.snapshotState,
        });
        continue;
      }
      // From here the row claims `available`. If the key is missing it's a
      // half-committed row — treat as none.
      if (!screen.snapshotKey) {
        out.set(screen.id, { signedUrl: null, updatedAt: null, state: 'none' });
        continue;
      }

      const updatedAt = screen.snapshotUpdatedAt ? screen.snapshotUpdatedAt.toISOString() : null;
      const isStale = screen.snapshotUpdatedAt
        ? Date.now() - screen.snapshotUpdatedAt.getTime() > SNAPSHOT_STALE_THRESHOLD_MS
        : true;

      // Cap the number of sign calls per list page. Rows past the cap still
      // carry their real state but no URL — the dashboard refreshes the visible
      // ones on demand. Realistic pages stay well under the cap.
      if (signed >= LIST_HYDRATE_SIGN_CAP) {
        out.set(screen.id, { signedUrl: null, updatedAt, state: isStale ? 'stale' : 'available' });
        continue;
      }

      const signedUrl = await this.urlSigner
        .signKey(screen.snapshotKey, SNAPSHOT_READ_TTL_SECONDS)
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn('Snapshot sign failed for screen ' + screen.id + ': ' + msg);
          return null;
        });
      if (signedUrl !== null) {
        signed += 1;
      }
      out.set(screen.id, {
        signedUrl,
        updatedAt,
        state: isStale ? 'stale' : 'available',
      });
    }
    return out;
  }

  /** Object key the bucket sees. Server-derived; player never picks. */
  snapshotKeyFor(screen: Screen): string {
    return `org/${screen.organizationId}/screens/${screen.id}/snapshot.jpg`;
  }
}
