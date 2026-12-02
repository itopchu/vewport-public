import type { ThumbnailEntityKind } from '../thumbnail.constants';

/**
 * Abstraction over the filesystem / object-store destination for entity
 * thumbnails (designs, compositions, video walls). The local implementation
 * writes to `apps/api/uploads/thumbnails` on disk; a future
 * `S3ThumbnailStorage` swaps the DI binding without touching the processor.
 *
 * Storage keying (see {@link LocalThumbnailStorage}): the NEW kinds
 * (`composition`, `videowall`) are namespaced under a `<kind>/` sub-path so a
 * composition and a design that happen to share a UUID can never collide.
 * The original `design` kind keeps its historical FLAT `<id>.jpg` key for
 * strict back-compat — design `thumbnail_url`s already persisted in the DB
 * point at the flat path, so renaming them would orphan live thumbnails.
 */
export interface ThumbnailStorage {
  /**
   * Persist `bytes` for the given entity id.
   *
   * @param entityId    The id of the design / composition / video wall.
   * @param bytes       The encoded thumbnail bytes.
   * @param contentType The MIME type (`image/jpeg` in the normal path).
   * @param kind        The entity family. Omitted ⇒ `'design'` (flat-key,
   *                    back-compat). The new kinds namespace under `<kind>/`.
   * @returns The public URL that should land in the entity's
   *          `thumbnail_url` column.
   */
  put(
    entityId: string,
    bytes: Buffer,
    contentType: string,
    kind?: ThumbnailEntityKind,
  ): Promise<string>;

  /** Delete a previously-stored thumbnail. No-op if it does not exist. */
  remove(entityId: string, kind?: ThumbnailEntityKind): Promise<void>;
}
