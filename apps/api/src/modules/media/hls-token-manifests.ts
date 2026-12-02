import type { MediaRendition } from '@vewport/shared-types';
import { hlsTokenManifestKey } from './media-keys';

/**
 * Stabilization 3.3 — pure text transforms that author the TOKEN-mode twins
 * of the HLS manifests at TRANSCODE time, so that in `MEDIA_DELIVERY=token`
 * mode a player fetches `master-token.m3u8` / `playlist-token.m3u8` straight
 * from the edge-cached `/m/<token>/<key>` media-gateway path instead of
 * hammering the live API-rewrite endpoints on every manifest refresh.
 *
 * Token URLs are a pure function of `(key, MEDIA_URL_SECRET)` — stable and
 * non-expiring — so the rewritten manifests are DETERMINISTIC: the same raw
 * manifest + secret always produces byte-identical output, which is what
 * makes the objects safe to author once and cache immutably.
 *
 * Every child URI must be ABSOLUTE in the twins: the gateway's
 * `secure_link_md5` hashes the full decoded object path, so a RELATIVE URI
 * resolved under `/m/<masterToken>/…` would inherit the MASTER's token and
 * 403 (the exact failure that forced the live-rewrite design). The
 * `tokenUrlFor` callback is `MediaTokenService.tokenUrl` — the single owner
 * of the token formula; this module never touches the crypto.
 *
 * Kept as pure functions (no DI) so the media worker uses them at authoring
 * time and the unit tests pin the output byte-for-byte without storage.
 */

/**
 * Rewrite an HLS *master* playlist into its token twin: every variant URI
 * (non-comment, non-blank, relative line) is replaced by the ABSOLUTE token
 * URL of that variant's own `-token.m3u8` twin — the twin, not the raw
 * playlist, because only the twin has tokenized segment URIs. Comments,
 * blanks, and already-absolute lines (e.g. a stitched external stream) pass
 * through verbatim.
 */
export function tokenizeMasterManifest(
  raw: string,
  masterKey: string,
  tokenUrlFor: (key: string) => string,
): string {
  const baseDir = directoryOf(masterKey);
  return raw
    .split(/\r?\n/)
    .map((line) => {
      if (line.length === 0 || line.startsWith('#')) return line;
      if (/^https?:\/\//i.test(line)) return line;
      return tokenUrlFor(hlsTokenManifestKey(baseDir + line));
    })
    .join('\n');
}

/**
 * Rewrite an HLS *variant* playlist into its token twin: every segment URI
 * is replaced by the ABSOLUTE token URL of the segment object, and the
 * `URI="…"` attribute inside `#EXT-X-MAP:` / `#EXT-X-KEY:` tags is tokenized
 * in place (init segments / key blobs must be fetchable by the same
 * headerless player). Comments without a URI, blanks, and already-absolute
 * lines pass through verbatim. Relative URIs resolve against the variant's
 * own directory — identical to how `MediaUrlSigner.rewriteVariantPlaylist`
 * resolves them on the live path, so both paths serve the same objects.
 */
export function tokenizeVariantPlaylist(
  raw: string,
  variantKey: string,
  tokenUrlFor: (key: string) => string,
): string {
  const baseDir = directoryOf(variantKey);
  return raw
    .split(/\r?\n/)
    .map((line) => {
      if (line.length === 0) return line;
      if (line.startsWith('#')) {
        return tokenizeUriAttribute(line, baseDir, tokenUrlFor);
      }
      if (/^https?:\/\//i.test(line)) return line;
      return tokenUrlFor(baseDir + line);
    })
    .join('\n');
}

/**
 * True when EVERY rendition of a transcoded asset carries the
 * `tokenPlaylistKey` marker the media worker stamps after successfully
 * authoring the full set of token twins (per-rung playlists + master).
 * This is the CHEAP legacy detector for the delivery seam: assets
 * transcoded before 3.3 shipped (or whose token authoring failed, or that
 * were transcoded in presign mode) have no marker and keep the live
 * manifest-rewrite URL — no per-request S3 probe, no 404 risk. Authoring
 * is all-or-nothing, so `every` and `some` agree by construction; `every`
 * is the safe check regardless.
 */
export function hasTokenHlsManifests(
  renditions: readonly MediaRendition[] | null | undefined,
): boolean {
  return (
    Array.isArray(renditions) &&
    renditions.length > 0 &&
    renditions.every(
      (r) => typeof r.tokenPlaylistKey === 'string' && r.tokenPlaylistKey.length > 0,
    )
  );
}

/**
 * Tokenize the `URI="…"` attribute of an `#EXT-X-MAP:` / `#EXT-X-KEY:` tag,
 * keeping the rest of the line intact. Absolute URIs and tags without a URI
 * pass through verbatim. Mirrors `MediaUrlSigner.signUriAttribute` on the
 * live-rewrite path.
 */
function tokenizeUriAttribute(
  line: string,
  baseDir: string,
  tokenUrlFor: (key: string) => string,
): string {
  const match = line.match(/URI="([^"]+)"/);
  if (!match) return line;
  const rawUri = match[1];
  if (/^https?:\/\//i.test(rawUri)) return line;
  return line.replace(match[0], 'URI="' + tokenUrlFor(baseDir + rawUri) + '"');
}

function directoryOf(key: string): string {
  return key.includes('/') ? key.slice(0, key.lastIndexOf('/') + 1) : '';
}
