export const THUMBNAIL_QUEUE = 'thumbnail-gen';

/**
 * The entity family a thumbnail job targets. The processor switches on this
 * to pick the right table to stamp `thumbnail_url` on and the right storage
 * sub-key. `'design'` is the original (pre-generalization) kind and stays
 * the back-compat default when a job omits the field (see
 * {@link normalizeThumbnailJobData}).
 */
export type ThumbnailEntityKind = 'design' | 'composition' | 'videowall';

/**
 * Payload for a `thumbnail-gen` job.
 *
 * Generalized from the design-only `{ designId, organizationId,
 * pngBytesBase64 }` shape: `entityKind` + `entityId` now identify any of
 * the three thumbnailable entities (design / composition / video wall). The
 * legacy `designId` field is retained as OPTIONAL so jobs enqueued by an
 * older producer still in the Redis queue at deploy time decode correctly —
 * {@link normalizeThumbnailJobData} folds it into `{ entityKind: 'design',
 * entityId: designId }`.
 */
export interface ThumbnailJobData {
  entityKind: ThumbnailEntityKind;
  entityId: string;
  organizationId: string;
  pngBytesBase64: string;
  /**
   * @deprecated Legacy design-only field. Present only on jobs enqueued by a
   * pre-generalization producer. New producers MUST set `entityKind` +
   * `entityId` instead.
   */
  designId?: string;
}

/** Loose shape a raw BullMQ job payload may have before normalization. */
interface RawThumbnailJobData {
  entityKind?: ThumbnailEntityKind;
  entityId?: string;
  organizationId: string;
  pngBytesBase64: string;
  designId?: string;
}

/**
 * Normalize a raw job payload into the canonical {@link ThumbnailJobData}.
 *
 * Back-compat: a payload carrying only the legacy `designId` (no
 * `entityKind`/`entityId`) is treated as a design thumbnail. This keeps any
 * job already sitting in the Redis queue from a previous deploy processable
 * without a queue drain.
 */
export function normalizeThumbnailJobData(
  raw: RawThumbnailJobData,
): ThumbnailJobData {
  if (raw.entityKind !== undefined && raw.entityId !== undefined) {
    return {
      entityKind: raw.entityKind,
      entityId: raw.entityId,
      organizationId: raw.organizationId,
      pngBytesBase64: raw.pngBytesBase64,
    };
  }
  if (raw.designId !== undefined) {
    return {
      entityKind: 'design',
      entityId: raw.designId,
      organizationId: raw.organizationId,
      pngBytesBase64: raw.pngBytesBase64,
    };
  }
  throw new Error(
    'Malformed thumbnail job payload: missing entityKind/entityId and legacy designId',
  );
}

/**
 * Target width of the generated thumbnail. Height is scaled proportionally
 * from the source canvas aspect ratio by Sharp.
 */
export const THUMBNAIL_TARGET_WIDTH = 640;
export const THUMBNAIL_JPEG_QUALITY = 72;
