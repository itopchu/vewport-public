export enum SnapshotState {
  AVAILABLE = 'available',
  UNAVAILABLE_IFRAME = 'unavailable_iframe',
  UNAVAILABLE_CORS = 'unavailable_cors',
}

export const SNAPSHOT_STATE_VALUES = [
  SnapshotState.AVAILABLE,
  SnapshotState.UNAVAILABLE_IFRAME,
  SnapshotState.UNAVAILABLE_CORS,
] as const;
