/**
 * Shape-only, locale-free description of a relative time. The actual
 * localized string is produced by the {@link useFormatRelativeTime}
 * hook (defined in `./useFormatRelativeTime.ts`) which maps each
 * variant to the matching `common.relativeTime.*` catalog key.
 *
 * Splitting "what time bucket are we in" from "how do we render it"
 * lets the bucketing logic stay a plain function (testable, callable
 * outside React) while keeping translations on a single source of
 * truth.
 */
export type RelativeTimeShape =
  | { kind: 'never' }
  | { kind: 'unknown' }
  | { kind: 'justNow' }
  | { kind: 'minutes'; count: number }
  | { kind: 'hours'; count: number }
  | { kind: 'days'; count: number };

/**
 * Buckets an ISO timestamp into a {@link RelativeTimeShape}. Returns
 * a `never` shape for null/undefined and an `unknown` shape for
 * unparsable strings — both states are visually distinct in the
 * catalog so operators can tell "we never heard from this player"
 * from "we got a bad timestamp back".
 */
export function relativeTimeShape(
  iso: string | null | undefined,
): RelativeTimeShape {
  if (!iso) {
    return { kind: 'never' };
  }
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) {
    return { kind: 'unknown' };
  }
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - then) / 1000));

  if (diffSec < 60) {
    return { kind: 'justNow' };
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return { kind: 'minutes', count: diffMin };
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return { kind: 'hours', count: diffHr };
  }
  const diffDay = Math.floor(diffHr / 24);
  return { kind: 'days', count: diffDay };
}

