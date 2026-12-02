import type { PlayEventEndedReason } from '@vewport/shared-types';
import { ScreenStatus } from '@vewport/shared-types';

/**
 * Maps a `ScreenStatus` enum value to its catalog key under
 * `analytics.statusBadge.*`. The enum stores lowercase string values
 * (`'online'`, `'offline'`, …) — see `packages/shared-types/src/enums.ts`.
 */
export type ScreenStatusBadgeKey =
  | 'screenOnline'
  | 'screenOffline'
  | 'screenError'
  | 'screenPairing';

export function screenStatusBadgeKey(status: ScreenStatus): ScreenStatusBadgeKey {
  switch (status) {
    case ScreenStatus.ONLINE:
      return 'screenOnline';
    case ScreenStatus.OFFLINE:
      return 'screenOffline';
    case ScreenStatus.ERROR:
      return 'screenError';
    case ScreenStatus.PAIRING:
      return 'screenPairing';
  }
}

/**
 * Maps a `PlayEventEndedReason` (or `undefined`, for forward-compat against
 * older rows) to its catalog key under `analytics.statusBadge.*`.
 */
export type PlayEndedReasonKey =
  | 'playCompleted'
  | 'playSkipped'
  | 'playReplaced'
  | 'playError'
  | 'playScreenOffline'
  | 'playUnknown';

export function playEndedReasonKey(
  reason: PlayEventEndedReason | undefined,
): PlayEndedReasonKey {
  switch (reason) {
    case 'completed':
      return 'playCompleted';
    case 'skipped':
      return 'playSkipped';
    case 'replaced':
      return 'playReplaced';
    case 'error':
      return 'playError';
    case 'screen_offline':
      return 'playScreenOffline';
    default:
      return 'playUnknown';
  }
}

/**
 * Activity-timeline bucket status mapping. Buckets are `'online' | 'offline'`
 * (see `ScreenActivityBucket` in `shared-types/analytics.ts`); the catalog
 * keys live under `analytics.statusBadge.bucket*`.
 */
export type BucketStatusBadgeKey = 'bucketOnline' | 'bucketOffline';

export function bucketStatusBadgeKey(
  status: 'online' | 'offline',
): BucketStatusBadgeKey {
  return status === 'online' ? 'bucketOnline' : 'bucketOffline';
}
