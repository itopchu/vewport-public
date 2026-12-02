import type { DefaultJobOptions } from 'bullmq';

/**
 * P1b — office/deck conversion queue. An uploaded `.pptx` (LibreOffice →
 * PDF → per-page PNG) or `.pdf` (poppler `pdftoppm` → per-page PNG) is
 * converted to per-page IMAGE media + a Playlist of single-image
 * Compositions with a per-page duration.
 *
 * Producer: `MediaService.createOfficeDocument` (always runs in the api).
 * Consumer: `OfficeConvertProcessor`, registered ONLY when
 * `OFFICE_CONVERT_WORKER_ENABLED=true` — the api image has no LibreOffice /
 * poppler, so it leaves the flag off and the job waits in Redis until the
 * dedicated `office-convert` compose service (Chromium-less, LibreOffice +
 * poppler image) drains it. Mirrors the screen-recorder's dark posture.
 */
export const OFFICE_CONVERT_QUEUE = 'office-convert';

export type OfficeConvertSourceKind = 'pptx' | 'pdf';

export interface OfficeConvertJobData {
  /** The source DOCUMENT media row to convert + flip to READY when done. */
  mediaId: string;
  organizationId: string;
  /** The user the generated page media / compositions / playlist are owned by. */
  uploadedByUserId: string;
  /** Object-storage key of the uploaded source file. */
  storageKey: string;
  /** Which converter pipeline to run. */
  sourceKind: OfficeConvertSourceKind;
  /** Display name for the generated playlist (defaults to the file name). */
  deckName: string;
}

/**
 * Single-attempt: a deck conversion is expensive (a headless LibreOffice
 * launch + rasterizing N pages) and a deterministic failure (corrupt deck,
 * missing binary) would only burn CPU on retry. The processor marks the
 * source media `failed` on error.
 */
export const OFFICE_CONVERT_DEFAULT_JOB_OPTIONS: DefaultJobOptions = {
  attempts: 1,
  removeOnComplete: { age: 86_400, count: 50 },
  removeOnFail: { age: 7 * 86_400, count: 200 },
};
