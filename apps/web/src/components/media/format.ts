'use client';

import { useCallback } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  OPTIMIZED_IMAGE_WIDTHS,
  type OptimizedImageVariants,
} from '@vewport/shared-types';

/**
 * Unit catalog keys for translated byte sizes. Matches
 * `media.unit.*` keys in `apps/web/messages/{en,nl}.json`.
 */
export type ByteUnitKey =
  | 'bytes'
  | 'kilobytes'
  | 'megabytes'
  | 'gigabytes'
  | 'terabytes';

/**
 * Shape-only, locale-free decomposition of a byte count into a
 * numeric value plus the catalog key for its unit. Splitting "what
 * unit are we in" from "how do we render the label" lets the
 * bucketing logic stay a plain function (testable, callable outside
 * React) while keeping translated unit labels on a single source of
 * truth.
 *
 * The `zero` variant covers the empty/invalid/exact-zero case so
 * consumers can render the localized `0 B` string via
 * `media.unit.zeroBytes` (which may differ in spacing across
 * locales).
 */
export type ByteSizeShape =
  | { kind: 'zero' }
  | { kind: 'sized'; value: number; fractionDigits: number; unitKey: ByteUnitKey };

const UNIT_KEYS: readonly ByteUnitKey[] = [
  'bytes',
  'kilobytes',
  'megabytes',
  'gigabytes',
  'terabytes',
];

/**
 * Buckets a raw byte count into a {@link ByteSizeShape}. Negative,
 * non-finite, or exact-zero inputs collapse to the `zero` variant.
 * The decimal/SI base (1000) matches the original `formatBytes`
 * behavior so on-screen values do not shift after migration.
 */
export function byteSizeShape(bytes: number): ByteSizeShape {
  if (!Number.isFinite(bytes) || bytes <= 0) return { kind: 'zero' };
  const exponent = Math.min(Math.floor(Math.log10(bytes) / 3), UNIT_KEYS.length - 1);
  const value = bytes / 1000 ** exponent;
  const fractionDigits = value >= 100 || exponent === 0 ? 0 : value >= 10 ? 1 : 2;
  const unitKey = UNIT_KEYS[exponent] ?? 'bytes';
  return { kind: 'sized', value, fractionDigits, unitKey };
}

/**
 * Hook returning a formatter that turns a byte count into a
 * locale-aware human-readable size using the `media.unit.*` catalog
 * keys. Numbers are formatted via `Intl.NumberFormat` so the decimal
 * separator follows the active locale (e.g. `1,5 MB` in nl, `1.5 MB`
 * in en).
 *
 * Non-React consumers should call {@link byteSizeShape} directly and
 * format the shape themselves; hooks cannot be invoked outside a
 * component / hook. See {@link formatBytes} for the back-compat
 * English shim.
 */
export function useFormatBytes(): (bytes: number) => string {
  const t = useTranslations('media.unit');
  const locale = useLocale();
  return useCallback(
    (bytes: number): string => {
      const shape = byteSizeShape(bytes);
      if (shape.kind === 'zero') return t('zeroBytes');
      const formatted = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 0,
        maximumFractionDigits: shape.fractionDigits,
      }).format(shape.value);
      return `${formatted} ${t(shape.unitKey)}`;
    },
    [t, locale],
  );
}

/**
 * Back-compat English formatter. Kept for any non-React consumers
 * that cannot call the {@link useFormatBytes} hook. New code in the
 * media surface should use the hook instead so the string follows
 * the active locale.
 */
export function formatBytes(bytes: number): string {
  const shape = byteSizeShape(bytes);
  if (shape.kind === 'zero') return '0 B';
  const englishUnit: Record<ByteUnitKey, string> = {
    bytes: 'B',
    kilobytes: 'KB',
    megabytes: 'MB',
    gigabytes: 'GB',
    terabytes: 'TB',
  };
  return `${shape.value.toFixed(shape.fractionDigits)} ${englishUnit[shape.unitKey]}`;
}

/**
 * A storage/byte CAP is "unlimited" when the API returns the unbounded
 * sentinel (`Number.MAX_SAFE_INTEGER`, ~9 PB) for plans like Enterprise.
 * Anything at or above 1 PB is treated as the sentinel — no real plan grants
 * a petabyte — so a tiny conversion drift (MB→bytes) or `Infinity` is caught
 * too. Below the threshold this collapses to {@link isFiniteByteLimit}.
 */
const UNLIMITED_BYTE_LIMIT = 1e15; // 1 PB — above any real plan, catches the sentinel

export function isFiniteByteLimit(bytes: number): boolean {
  return Number.isFinite(bytes) && bytes < UNLIMITED_BYTE_LIMIT;
}

/**
 * Formats a byte *limit* (cap), rendering the unbounded sentinel as a
 * caller-supplied localized "unlimited" label instead of a nonsense literal
 * like "9007 TB". Finite caps fall through to {@link formatBytes}.
 *
 * Pass `t('metrics.unlimited')` (or any localized string) as `unlimitedLabel`
 * so the word follows the active locale.
 */
export function formatByteLimit(bytes: number, unlimitedLabel: string): string {
  if (!isFiniteByteLimit(bytes)) return unlimitedLabel;
  return formatBytes(bytes);
}

/**
 * The precise fill ratio of a storage cap as a percentage, kept to a
 * fixed number of decimals (default 2 → e.g. `23.45`). Unlike the ring's
 * big rounded number, this is the exact figure surfaced in tooltips /
 * captions. Returns `null` when the cap is unlimited or non-finite, when
 * the cap is zero (avoids divide-by-zero), or when `usedBytes` is not a
 * finite non-negative number — callers should then render no percentage.
 * The result is clamped to the 0–100 range so transient over-quota reads
 * never display a nonsense `> 100%` figure.
 */
export function exactStoragePercent(
  usedBytes: number,
  limitBytes: number,
  fractionDigits = 2,
): number | null {
  if (!isFiniteByteLimit(limitBytes) || limitBytes <= 0) return null;
  if (!Number.isFinite(usedBytes) || usedBytes < 0) return null;
  const raw = (usedBytes / limitBytes) * 100;
  const clamped = Math.min(100, Math.max(0, raw));
  const factor = 10 ** fractionDigits;
  return Math.round(clamped * factor) / factor;
}

/**
 * The remaining (unused) bytes under a finite cap, never negative.
 * Returns `null` for an unlimited / non-finite cap (where "available"
 * is meaningless) so callers can omit the figure for unlimited plans.
 */
export function remainingBytes(usedBytes: number, limitBytes: number): number | null {
  if (!isFiniteByteLimit(limitBytes)) return null;
  const used = Number.isFinite(usedBytes) && usedBytes > 0 ? usedBytes : 0;
  return Math.max(0, limitBytes - used);
}

export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const remaining = total % 60;
  return `${minutes}:${remaining.toString().padStart(2, '0')}`;
}

export function formatDimensions(width: number | null, height: number | null): string | null {
  if (!width || !height) return null;
  return `${width} × ${height}`;
}

/**
 * Mime types that can carry an alpha channel. Used by the gallery
 * tiles + preview modal to decide whether to render the
 * checkerboard "transparency" backdrop instead of a flat colour, so
 * users can tell the difference between "the image background is
 * white" and "the image has transparent pixels".
 *
 * GIF is included because animated/static GIFs commonly use a
 * single transparent colour-table index. JPEG is intentionally
 * excluded — the format has no alpha channel.
 */
const ALPHA_CAPABLE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/webp',
  'image/svg+xml',
  'image/gif',
]);

/**
 * True when an asset's mime type can carry transparency, so the
 * thumbnail / preview should render against the checkerboard
 * pattern rather than a flat backdrop.
 */
export function isAlphaCapableMimeType(mimeType: string | null | undefined): boolean {
  if (!mimeType) return false;
  return ALPHA_CAPABLE_MIME_TYPES.has(mimeType.toLowerCase());
}

/**
 * The largest variant width a grid card ever needs. Library tiles render
 * at roughly a third of the viewport, so a ~640 px-wide source already
 * covers a 2× retina tile. We therefore stop at the 768 rung and never
 * hand a card the 1280/1920 originals.
 */
const MAX_CARD_VARIANT_WIDTH = 768;

/**
 * Pick the smallest server-authored, alpha-preserving WebP variant URL
 * suitable for a small grid card. The `optimizedVariants.webp` map keys
 * each {@link OPTIMIZED_IMAGE_WIDTHS} rung to an already-signed GET URL
 * (the list/detail endpoint signs the manifest just like `url`/
 * `thumbnailUrl`), so the returned string is directly usable as an
 * `<img src>`.
 *
 * Walking the canonical width list ascending returns the first rung
 * present at or below {@link MAX_CARD_VARIANT_WIDTH} — typically the
 * 480 px WebP, a few KB instead of the multi-MB original. Returns `null`
 * when no manifest exists or no rung is within the card budget, so the
 * caller can fall back to the server thumbnail (JPEG) and then the
 * full-size original as a last resort.
 *
 * WebP is preferred over the JPEG thumbnail for alpha-capable sources
 * because WebP preserves transparency; for opaque sources the JPEG
 * thumbnail remains the better default and this helper is not consulted.
 */
export function smallestOptimizedVariantUrl(
  variants: OptimizedImageVariants | undefined,
): string | null {
  const webp = variants?.webp;
  if (!webp) return null;
  for (const width of OPTIMIZED_IMAGE_WIDTHS) {
    if (width > MAX_CARD_VARIANT_WIDTH) break;
    const url = webp[width];
    if (typeof url === 'string' && url.length > 0) return url;
  }
  return null;
}
