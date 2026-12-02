import { randomSlugSuffix, slugifyScreenName } from '../../screens/utils/slug.util';

/**
 * Compose a fresh, globally-unique-candidate slug for a video-wall tile:
 * `<stem>-<suffix>`. Reuses the EXACT screen-slug primitives
 * ({@link slugifyScreenName} for the URL-safe stem and {@link randomSlugSuffix}
 * for the 4-char Crockford base32 suffix) so tiles and screens share one
 * unambiguous alphabet. The random suffix means re-runs produce different
 * slugs — the caller retries on a unique-index collision, exactly like
 * `ScreensService.create`. The stem falls back to `screen` for an
 * all-punctuation name; a tile-specific fallback isn't worth a second copy of
 * the slugify logic.
 */
export function buildTileSlug(name: string): string {
  return slugifyScreenName(name) + '-' + randomSlugSuffix();
}
