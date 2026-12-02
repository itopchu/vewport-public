import { createHash } from 'node:crypto';
import type { PlayerConfigDto } from './dto/player-config.dto';

/**
 * Content-identity ETag for the player config (Session 6.8 — player
 * efficiency). The player refetches its ~MB config on a 6h cadence and on
 * every `content:updated` nudge; when nothing changed that is a wasted
 * download. A `GET /v1/player/config` that carries a matching `If-None-Match`
 * can be answered `304 Not Modified` with no body.
 *
 * The ETag is computed over a CONTENT-IDENTITY projection of the UNSIGNED
 * config — i.e. what the screen will render — not the signed payload:
 *
 *  - The signed payload's media URLs rotate per fetch in presign mode, so
 *    hashing it would never match. Hashing the unsigned content is stable.
 *  - `activeSchedule.resolvedAt` is stamped `now` on every build (it records
 *    WHEN the resolve ran, not WHAT resolved), so it is excluded — otherwise
 *    the ETag would change every second.
 *
 * The `mode` salt (MEDIA_DELIVERY) is folded in so that flipping presign↔token
 * — which changes the SHAPE of every served media URL — invalidates any ETag a
 * player cached under the other mode.
 *
 * IMPORTANT: a 304 is only SAFE in token mode (the controller gates on it).
 * In presign mode the player's cached signed URLs expire, so the server must
 * always return a freshly-signed 200 even when the content identity matches.
 */
export function computeConfigEtag(config: PlayerConfigDto, mode: string): string {
  const identity = contentIdentity(config);
  const hash = createHash('sha256')
    .update(mode + '\n' + JSON.stringify(identity))
    .digest('hex')
    .slice(0, 40);
  // Weak validator: marks semantic equivalence of the rendered content, not
  // byte-equality of the (separately-signed) served body.
  return 'W/"cfg-' + hash + '"';
}

/**
 * Whether a request's `If-None-Match` header value satisfies `etag`. Handles a
 * comma-separated list, the `*` wildcard, surrounding whitespace, and the weak
 * `W/` prefix on either side (RFC 9110 §13.1.2 — weak comparison).
 */
export function ifNoneMatchSatisfied(
  headerValue: string | undefined,
  etag: string,
): boolean {
  if (!headerValue) return false;
  if (headerValue.trim() === '*') return true;
  const want = stripWeak(etag);
  return headerValue.split(',').some((candidate) => stripWeak(candidate) === want);
}

function stripWeak(tag: string): string {
  return tag.trim().replace(/^W\//, '');
}

/**
 * Project the config down to the fields that determine what a screen renders,
 * dropping per-build volatile metadata (`activeSchedule.resolvedAt`).
 */
function contentIdentity(config: PlayerConfigDto): unknown {
  const { activeSchedule, orgFonts, orgWidgetPlugins, lastContent, ...rest } = config;
  // Resolution time changes on every read; the full program and sound flag do
  // affect rendering and must remain in the semantic identity.
  const resolvedContent = lastContent
    ? Object.fromEntries(Object.entries(lastContent).filter(([key]) => key !== 'assignedAt'))
    : undefined;
  const schedule = activeSchedule
    ? {
        id: activeSchedule.id,
        name: activeSchedule.name,
        nextBoundaryAt: activeSchedule.nextBoundaryAt,
      }
    : null;
  // ADR 179 — project org fonts to their STABLE identity (id + family +
  // format), dropping the per-build signed `url` (which rotates every fetch in
  // presign mode). A font add / remove / rename still changes this identity, so
  // the player refetches to pick up the new FontFace set; a plain re-sign does
  // not churn the ETag.
  const fonts = Array.isArray(orgFonts)
    ? orgFonts.map((f) => ({ id: f.id, family: f.family, format: f.format }))
    : [];
  // ADR 183 — project widget plugins to their STABLE identity (id + version +
  // entryUrl), dropping nothing that rotates (the entryUrl is a token /m/ path,
  // stable across refreshes). An install / enable / disable / re-upload changes
  // this identity so the player refetches; a plain re-sign does not churn it.
  const widgetPlugins = Array.isArray(orgWidgetPlugins)
    ? orgWidgetPlugins.map((p) => ({
        id: p.id,
        version: p.version,
        entryUrl: p.entryUrl,
        deliveryProfile: p.deliveryProfile,
        mode: p.mode,
        size: p.size,
        dataNeeds: p.dataNeeds,
      }))
    : [];
  return {
    ...rest,
    ...(resolvedContent ? { lastContent: resolvedContent } : {}),
    activeSchedule: schedule,
    orgFonts: fonts,
    orgWidgetPlugins: widgetPlugins,
  };
}
