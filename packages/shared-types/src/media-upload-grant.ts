/** Controlled upload identity. No storage capability is issued by reservation. */
export const MEDIA_UPLOAD_GRANT_PROTOCOL = 'vewport-upload/1' as const;
export const MEDIA_UPLOAD_GRANT_STATES = ['reserved', 'cancelled', 'expired', 'creating', 'prepared', 'uncertain'] as const;
export type MediaUploadGrantState = typeof MEDIA_UPLOAD_GRANT_STATES[number];
export const MAX_DIRECT_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;
export const MEDIA_UPLOAD_PART_BYTES = 5 * 1024 * 1024;
export const MEDIA_UPLOAD_HTTP_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export interface MediaUploadCapabilities {
  enabled: boolean; protocol: typeof MEDIA_UPLOAD_GRANT_PROTOCOL; partBytes: number;
  maxFileBytes: number; mimeTypes: string[];
}
export const MEDIA_UPLOAD_GRANT_PROGRESS_PHASES = ['reserved', 'preparing', 'preparation-unconfirmed', 'ready-for-chunks', 'write-unconfirmed', 'bytes-acknowledged', 'completion-unconfirmed', 'completion-acknowledged', 'verified', 'adoption-unconfirmed', 'adopted', 'cancellation-requested', 'cancellation-cleanup', 'cancelled', 'expired'] as const;

/** Durable facts only: an unconfirmed operation may still be running or may have failed. */
export interface MediaUploadGrantProgress {
  phase: typeof MEDIA_UPLOAD_GRANT_PROGRESS_PHASES[number];
  /** SQL-acknowledged bytes; never inferred from a started or provider-only write. */
  acceptedBytes: number;
  /** Caller-generated identities only; no private transport/provider identifiers. */
  writeOperationId: string | null;
  finishOperationId: string | null;
}

export interface ReserveMediaUploadGrantRequest {
  clientNonce: string;
  filename: string;
  size: number;
  mimeType: string;
}

/** Creator-scoped metadata; never contains a storage key, URL or bearer token. */
export interface MediaUploadGrantSnapshot {
  id: string;
  clientNonce: string;
  protocol: typeof MEDIA_UPLOAD_GRANT_PROTOCOL;
  generation: 1;
  state: MediaUploadGrantState;
  filename: string;
  mimeType: string;
  expectedBytes: number;
  reservedBytes: number;
  createdAt: string;
  expiresAt: string;
  closedAt: string | null;
  /** Controlled HTTP is enabled for this input; operation admission still checks current state/authority. */
  canUpload: boolean;
  /** Absent on older servers. Missing progress must never be treated as offset zero. */
  progress?: MediaUploadGrantProgress;
  /** A started transport is fenced, but its bytes/writers remain owned until retirement is confirmed. */
  cancellationRequestedAt?: string | null;
}
