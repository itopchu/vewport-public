import type { Screen } from '@vewport/shared-types';

/**
 * Is this screen bound to a physical device?
 *
 * `locked` is the authoritative bind flag from the API (`tokenHash !== null`).
 * For payloads minted before that field existed we fall back to status: any
 * status other than `pairing` means a device has been bound at some point
 * (a paired screen can still be `offline`, so we must NOT key the fallback on
 * `online`).
 *
 * Note: {@link import('@/components/screens/PairingAccessCard')} deliberately
 * uses a different `?? status === 'online'` fallback to drive its URL-masking
 * default (ST-9) — that is a presentation choice, not a bind-state check, and
 * is intentionally not shared with this predicate.
 */
export function isScreenPaired(screen: Pick<Screen, 'locked' | 'status'>): boolean {
  return screen.locked ?? screen.status !== 'pairing';
}
