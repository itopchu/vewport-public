import type { Design } from '@vewport/shared-types';
import type { SaveCanvasPayload, UpdateDesignPayload } from '@/lib/designs-api';

/**
 * Auth snapshot used by the best-effort unload flush (`fetch keepalive`). The
 * tenant path reads this from `authStore`; the admin path reads the admin
 * token from `adminAuthStore` (and never sends an org id).
 */
export interface DesignerFlushAuth {
  /** Bearer token to attach, or null when none is available (flush is skipped). */
  accessToken: string | null;
  /** Active org id for the `X-Org-Id` header, or null to omit it. */
  orgId: string | null;
  /**
   * Absolute URL the keepalive PUT targets — fully resolved by the adapter so
   * the tenant and admin paths can point at different endpoints. The flush
   * sends `{ canvasData, animationData, expectedVersion }` as the JSON body.
   */
  url: string;
}

/**
 * Pluggable data layer for the designer.
 *
 * ADDITIVE seam: when a `DesignerDataAdapter` is NOT provided, the designer
 * uses its existing tenant functions byte-for-byte (the default tenant
 * behaviour is unchanged). When provided, every load / save / metadata-update /
 * unload-flush routes through the adapter instead. This lets the platform-admin
 * console open ANY org's design in the SAME designer and persist it via
 * admin-scoped endpoints — without impersonation and without changing the
 * tenant path.
 *
 * Each method returns a `Design`-shaped object (the admin adapter maps its
 * `AdminDesignDetail` onto this shape) so the shared loader / autosave hooks
 * consume one type regardless of source.
 */
export interface DesignerDataAdapter {
  /** Load the full design (incl. `canvasData` + `currentVersion`). */
  loadDesign: (id: string) => Promise<Design>;
  /** Save the canvas; resolves to the updated design (with the new version). */
  saveCanvas: (id: string, payload: SaveCanvasPayload) => Promise<Design>;
  /** Update design metadata (rename); resolves to the updated design. */
  updateMeta: (id: string, payload: UpdateDesignPayload) => Promise<Design>;
  /**
   * Upload a freshly-captured PNG thumbnail (base64). OPTIONAL: when omitted,
   * the shared thumbnail-capture hook SKIPS the upload entirely rather than
   * falling back to the tenant endpoint (an admin has no tenant org to POST to,
   * so the tenant call would 404 / eject to /login). The admin adapter points
   * it at the admin-scoped endpoint so an admin edit refreshes the customer's
   * preview.
   */
  uploadThumbnail?: (id: string, pngBytesBase64: string) => Promise<void>;
  /**
   * Resolve the auth + endpoint for the best-effort unload flush. Returns null
   * when a flush cannot be attempted (e.g. no token), in which case the hook
   * skips the keepalive request.
   */
  getFlushTarget: (id: string) => DesignerFlushAuth | null;
}
