import type { ScreenContentPayload } from '@vewport/shared-types';

/**
 * Content-identity signature for a resolved {@link ScreenContentPayload}
 * (Session 6.8 — player efficiency). The engine re-applies content from several
 * paths (cold-connect hydrate, `content:updated`, `config:updated`, the periodic
 * URL refresh). When the content a screen is showing hasn't actually changed,
 * re-mounting it tears the DOM down and back up — the visible "flash" and a
 * needless playlist restart. Comparing this signature lets the engine skip the
 * re-render when nothing changed.
 *
 * Two classes of value are normalised OUT so an unchanged program signs
 * identically across fetches:
 *
 *  - `assignedAt`: stamped `now` every time the engine synthesises a payload —
 *    it records WHEN content was applied, not WHAT was applied.
 *  - The rotating `?X-Amz-…` query on presigned media URLs: the SAME asset
 *    re-signed in a later config is the same bytes (and the service-worker
 *    media cache serves them by path regardless of the signature). Only the
 *    presign query is stripped — a non-presigned query (e.g. a YouTube `?v=`)
 *    is preserved, so a genuine embed/source change still changes the signature.
 *  - The rotating capability params (`org`/`exp`/`sig`) on the API's
 *    `/v1/media/player-hls/…` manifest URLs: they re-sign per resolve exactly
 *    like a presign, so leaving them in would defeat the dedupe for every
 *    payload that carries an `hlsUrl`. Stripped ONLY on URLs whose path
 *    contains the player-hls route marker — `org`/`exp`/`sig` may be
 *    meaningful params elsewhere — and only those three params: any other
 *    query param on such a URL is preserved.
 *
 * IMPORTANT: because the presign query is normalised out, a caller that needs
 * freshly-signed URLs to actually reach the DOM (the periodic URL refresh in
 * presign mode, or a reconnect after a long offline window) must FORCE the
 * re-render rather than relying on this signature.
 */
export function contentSignature(payload: ScreenContentPayload): string {
  return JSON.stringify(normalizeForSignature(payload));
}

/**
 * Raw byte-identity key for a payload (Sprint 4.3 — forced-refresh dedupe).
 * Strips ONLY `assignedAt` (stamped `now` every time the engine synthesises a
 * payload) and keeps every URL VERBATIM — including the rotating `?X-Amz-…`
 * presign query and the player-hls capability params that
 * {@link contentSignature} normalises out.
 *
 * Because it strips a strict subset of what the signature strips, raw-key
 * equality implies signature equality. The engine uses the pair to classify a
 * FORCED refresh of an identity-unchanged program:
 *
 *  - raw keys EQUAL   → byte-identical payload (token mode: URLs stable).
 *    Nothing rotated ⇒ nothing to renew ⇒ skip the re-render entirely. Safe
 *    by construction: had the server rotated any expiring credential, the
 *    bytes would differ.
 *  - raw keys DIFFER  → only rotated signed-URL material changed (presign /
 *    capability re-sign). The fresh URLs must reach the DOM before the old
 *    ones expire — re-apply through the normal per-kind reconciliation.
 */
export function contentRawKey(payload: ScreenContentPayload): string {
  return JSON.stringify(stripAssignedAt(payload));
}

function stripAssignedAt(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripAssignedAt);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'assignedAt') continue;
      out[key] = stripAssignedAt(val);
    }
    return out;
  }
  return value;
}

/**
 * Path marker of the API's capability-URL HLS routes (the media gateway's
 * `/v1/media/player-hls/…` manifest/rendition endpoints). Their `org`/`exp`/
 * `sig` query params rotate per resolve, so the signature strips them —
 * ONLY on URLs whose PATH carries this marker.
 */
const PLAYER_HLS_PATH_MARKER = '/media/player-hls/';
/** The rotating capability params on a player-hls URL (`key=` prefixes). */
const CAPABILITY_PARAM_RE = /^(?:org|exp|sig)=/;

/**
 * Signature normalization for ONE URL-shaped string — the exact string
 * branch of {@link contentSignature}'s recursive walk, exported so other
 * engine components (the ContentRenderer livestream reconcile compare)
 * apply the SAME rotation-normalization rules instead of forking them:
 *
 *  - a `?X-Amz-…` presigned query is dropped whole (rotating presign);
 *  - on `/media/player-hls/` capability URLs ONLY the rotating
 *    `org`/`exp`/`sig` params are dropped — every other param survives;
 *  - anything else is returned verbatim.
 *
 * Pinned against {@link contentSignature} by a parity test — this function
 * must never drift from what the signature does to the same string.
 */
export function normalizeUrlForSignature(value: string): string {
  const q = value.indexOf('?');
  if (q !== -1) {
    if (/[?&]X-Amz-/.test(value)) {
      return value.slice(0, q);
    }
    const path = value.slice(0, q);
    if (path.includes(PLAYER_HLS_PATH_MARKER)) {
      // Strip ONLY the rotating capability params; any other query param
      // on the URL is a genuine source difference and must survive.
      const kept = value
        .slice(q + 1)
        .split('&')
        .filter((param) => !CAPABILITY_PARAM_RE.test(param));
      return kept.length > 0 ? path + '?' + kept.join('&') : path;
    }
  }
  return value;
}

function normalizeForSignature(value: unknown): unknown {
  if (typeof value === 'string') {
    return normalizeUrlForSignature(value);
  }
  if (Array.isArray(value)) {
    return value.map(normalizeForSignature);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'assignedAt') continue;
      out[key] = normalizeForSignature(val);
    }
    return out;
  }
  return value;
}
