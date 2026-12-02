/** Fixed transport safety bound for a low-resolution JPEG snapshot. */
export const SCREEN_SNAPSHOT_MAX_BYTES = 60_000;

export interface SnapshotUploadUrlRequest {
  /** Exact size of the already-encoded JPEG; bound into the PUT signature. */
  byteSize: number;
}

export interface SnapshotUploadUrlBundle {
  uploadUrl: string;
  key: string;
  contentType: string;
  maxBytes: number;
  expiresAt: string;
}

export interface SnapshotCommitResult {
  skipped: boolean;
  updatedAt: string;
}
