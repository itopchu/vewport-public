/**
 * P1a — Canva Connect bridge contract (shared by the API + web app).
 *
 * The bridge is env-gated/dark: `enabled` reflects whether the server has
 * Canva Connect credentials configured at all; `connected` whether THIS org
 * has completed the OAuth connect. The web app uses these to show "Connect
 * Canva" vs "Import from Canva" vs a disabled "not configured" affordance.
 */
export interface CanvaConnectionStatus {
  /** Server has CANVA_CLIENT_ID + CANVA_CLIENT_SECRET configured. */
  enabled: boolean;
  /** This organization has a stored Canva OAuth grant. */
  connected: boolean;
  /** ISO timestamp the org connected, when connected. */
  connectedAt?: string;
  /** ISO timestamp the access grant expires, when known. */
  expiresAt?: string | null;
}

/** A Canva design as listed for the import picker. */
export interface CanvaDesignSummary {
  id: string;
  title: string;
  thumbnailUrl: string | null;
  updatedAt?: string;
}

/** Result of importing a Canva design into the media library. */
export interface CanvaImportResult {
  mediaId: string;
  designId: string;
  /** True when the import overwrote an existing asset (re-import). */
  updated: boolean;
}
