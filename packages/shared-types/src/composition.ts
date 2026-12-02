import type { DesignData } from './design';
import type { MediaType, StreamProtocol } from './enums';
import type { EmbedProvider } from './embed';
import type { OptimizedImageVariants } from './media';
import type { ResolvedStreamAuth } from './stream';

/**
 * Composition — the "page" layer of the content hierarchy
 * (Media → Design → **Composition** → Playlist → Screen → VideoWall).
 *
 * A Composition is a reusable canvas that *places* other content
 * (Designs, Media, widgets, livestreams) at positions. Every Placement
 * holds an **id reference** to its source entity — never an embedded
 * copy — so an edit to a referenced Design/Media propagates to every
 * Composition that places it (live binding lands in a later phase).
 *
 * The backend enforces this shape in `CompositionResponseDto.from(entity)`
 * — keep them in lockstep.
 */

export enum CompositionStatus {
  DRAFT = 'draft',
  PUBLISHED = 'published',
  ARCHIVED = 'archived',
}

/**
 * How a Placement's content is fitted into its transform rectangle.
 * Mirrors CSS object-fit semantics plus `tile` (repeat).
 */
export type PlacementFitMode = 'cover' | 'contain' | 'stretch' | 'tile';

export const PLACEMENT_FIT_MODES: readonly PlacementFitMode[] = [
  'cover',
  'contain',
  'stretch',
  'tile',
] as const;

/**
 * Position + size of a Placement on the composition canvas, in canvas
 * (design) pixels. `zIndex` is the explicit stacking order; higher draws
 * on top. `rotation` is degrees clockwise about the rectangle centre.
 */
export interface PlacementTransform {
  x: number;
  y: number;
  w: number;
  h: number;
  rotation?: number;
  zIndex: number;
}

/**
 * The content a Placement references. A Placement can NEVER reference
 * another Composition — that rule is enforced at the DTO validation
 * layer to make transitive reference cycles structurally impossible.
 */
export type PlacementContent =
  | { kind: 'design'; designId: string }
  /**
   * A placed media asset. `muted` / `volume` apply only to video media:
   *  - `muted` omitted ⇒ MUTED (signage default — preserves today's behaviour);
   *  - `volume` (0..1) omitted ⇒ full when unmuted.
   * Both are ignored for image media.
   */
  | { kind: 'media'; mediaAssetId: string; muted?: boolean; volume?: number }
  | { kind: 'widget'; widgetType: string; config: Record<string, unknown> }
  | { kind: 'livestream'; url: string }
  /**
   * External embed (YouTube / Vimeo / generic webpage). `url` is the
   * inline external URL the player frames; `mediaAssetId` optionally
   * references a saved EMBED MediaAsset (so an edit to that asset's URL
   * propagates) — when set, the resolver prefers the asset's `externalUrl`
   * and falls back to the inline `url`.
   */
  | { kind: 'embed'; mediaAssetId: string | null; url: string }
  /**
   * External video stream played in a real `<video>` (HLS via hls.js, or a
   * progressive `file` source) — distinct from `embed` (iframe). The
   * placement references a saved STREAM MediaAsset by id; the resolver
   * reads its `externalUrl` + `streamProtocol` and (if a connection exists)
   * injects the resolved auth. There is no inline url arm: a stream's URL +
   * protocol + auth always live on the saved asset so the secret is managed
   * in one place.
   */
  | { kind: 'stream'; mediaAssetId: string };

export type PlacementContentKind = PlacementContent['kind'];

export const PLACEMENT_CONTENT_KINDS: readonly PlacementContentKind[] = [
  'design',
  'media',
  'widget',
  'livestream',
  'embed',
  'stream',
] as const;

/**
 * A composition-level background audio track. References an AUDIO media
 * asset by id (never an embedded copy, so an edit to the asset propagates)
 * that the player mounts as a hidden looped `<audio>` for the duration the
 * composition is on screen. Independent of any per-placement video sound.
 *
 *  - `volume` (0..1) omitted ⇒ full;
 *  - `loop` omitted ⇒ true (a background bed normally repeats).
 *
 * A composition without an `audioTrack` is silent — today's behaviour.
 */
export interface AudioTrack {
  mediaAssetId: string;
  volume?: number;
  loop?: boolean;
}

/**
 * A single placed instance on a composition canvas. `id` is
 * client-generated (stable across re-saves so the player can hot-swap a
 * single placement without tearing down siblings).
 */
export interface Placement {
  id: string;
  name?: string;
  transform: PlacementTransform;
  content: PlacementContent;
  fitMode: PlacementFitMode;
  opacity?: number;
}

/**
 * API shape for a Composition record.
 *
 * `placements` is populated by `GET /:id` and write responses; the list
 * endpoint strips it (sends `[]`) to keep payloads small — mirror the
 * Design `from()` / `fromSummary()` projection split.
 */
export interface Composition {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  canvasW: number;
  canvasH: number;
  backgroundColor: string | null;
  placements: Placement[];
  /**
   * Optional background audio bed played for the duration the composition is
   * on screen. `null` / absent ⇒ silent (today's behaviour). The referenced
   * AUDIO media asset is resolved to a signed URL for the player.
   */
  audioTrack?: AudioTrack | null;
  thumbnailUrl: string | null;
  status: CompositionStatus;
  currentVersion: number;
  /**
   * True for compositions auto-created by a migration / convenience
   * wrapper (e.g. "show one composition on a screen" silently wraps it
   * in a one-page playlist). Hidden from the library list by default;
   * surfaced with `?includeAuto=true`.
   */
  isAuto: boolean;
  createdById: string | null;
  lastEditedById: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CompositionsListPage {
  data: Composition[];
  nextCursor: string | null;
}

/**
 * Payload for the conflict-detail body returned by
 * `PUT /v1/compositions/:id/placements` with status 409. The composer's
 * save hook opens a merge/reload dialog with these values (Phase 2+).
 */
export interface CompositionConflictDetails {
  latestVersion: number;
  latestPlacements: Placement[];
}

/** One entity that depends on a Composition (reverse-dependency edge). */
export interface CompositionDependentPlaylist {
  playlistId: string;
  playlistName: string;
}

/**
 * Reverse-dependency snapshot for a Composition: every entity that would
 * break if it were deleted. In Phase 1 nothing references a Composition
 * yet (PlaylistItem.compositionId arrives in Phase 3), so `playlists` is
 * always empty; the shape is stable so consumers don't churn later.
 */
export interface CompositionDependents {
  compositionId: string;
  playlists: CompositionDependentPlaylist[];
}

/** Max placements a single composition may hold (bounded for payload + index cost). */
export const MAX_PLACEMENTS_PER_COMPOSITION = 16;

/** Composition canvas dimension bounds — mirror the Design canvas bounds. */
export const COMPOSITION_CANVAS_MIN_WIDTH = 320;
export const COMPOSITION_CANVAS_MAX_WIDTH = 7680;
export const COMPOSITION_CANVAS_MIN_HEIGHT = 240;
export const COMPOSITION_CANVAS_MAX_HEIGHT = 4320;

// ────────────────────────────────────────────────────────────
// Resolved (player-facing) composition shapes — Phase 4
// ────────────────────────────────────────────────────────────
//
// The DB stores a Composition with `Placement[]` that hold *id references*
// (designId / mediaAssetId / livestream url / widget config). For the
// player, the API resolves each reference to the *current* content (a
// design canvas, a signed media URL, …) and emits a `ResolvedComposition`.
// This is still a snapshot — live propagation of subsequent edits is a
// later phase; here the resolved payload simply embeds whatever the
// referenced entities point at *right now*.

/**
 * A Placement with its referenced content resolved to concrete,
 * render-ready data. Mirrors {@link Placement} (same `id`, `transform`,
 * `fitMode`, `opacity`) but swaps `content` for {@link ResolvedPlacementContent}.
 */
export interface ResolvedPlacement {
  id: string;
  name?: string;
  transform: PlacementTransform;
  fitMode: PlacementFitMode;
  opacity?: number;
  content: ResolvedPlacementContent;
}

/**
 * Resolved counterpart of {@link PlacementContent}. Each arm keeps the
 * original reference id (for client-side hot-swap keying later) plus the
 * embedded current value. A `design`/`media` whose source entity is
 * missing/unreadable resolves with a `null` payload so the renderer can
 * draw a "missing content" frame for that single placement without
 * failing the whole composition.
 */
export type ResolvedPlacementContent =
  | { kind: 'design'; designId: string; design: DesignData | null }
  | {
      kind: 'media';
      mediaAssetId: string;
      /** Signed, time-limited GET URL the player can fetch directly, or null when unresolvable. */
      url: string | null;
      mediaType: MediaType | null;
      mimeType: string | null;
      /**
       * VIDEO-only poster/first-frame: the asset's stored thumbnail, shown by
       * the player's `<video poster>` until the first frame decodes (kills the
       * black box). Carried RAW (un-signed) like `url` — the player-api
       * `signPayload` walk presigns it downstream. Omitted for images, for
       * videos whose thumbnail is not (yet) generated, and for missing assets.
       */
      posterUrl?: string;
      /**
       * VIDEO-only adaptive stream: the player-facing HLS master-manifest
       * URL for the asset's transcoded rendition ladder. Unlike `url` /
       * `posterUrl` (RAW bucket URLs re-signed by the player-api
       * `signPayload` walk) this is a self-authenticating API capability
       * URL (HMAC signature + expiry in the query — see the api's
       * `PlayerHlsUrlSigner`) that the walk passes through verbatim and a
       * headerless `<video>`/hls.js can fetch directly. Present only for
       * VIDEO assets whose transcode succeeded; absent ⇒ the renderer
       * falls back to progressive playback of `url`.
       */
      hlsManifestUrl?: string;
      /**
       * IMAGE-only low-res preview tiers: the asset's server-authored
       * webp/avif variant manifest with every storage key already resolved
       * to a **signed URL** (player TTL). Unlike `url` (RAW, re-signed by
       * the player-api `signPayload` walk) these arrive pre-signed — the
       * walk re-signs presigned bucket URLs harmlessly and passes `/m/`
       * token URLs through verbatim, so both delivery modes survive it.
       * Present only for IMAGE assets whose optimizer ran; absent ⇒ the
       * renderer falls back to the full-resolution `url`.
       */
      optimizedVariants?: OptimizedImageVariants;
      /** Video sound: omitted ⇒ muted (signage default). Ignored for images. */
      muted?: boolean;
      /** Video sound: volume 0..1, omitted ⇒ full. Ignored for images. */
      volume?: number;
    }
  | { kind: 'widget'; widgetType: string; config: Record<string, unknown> }
  | { kind: 'livestream'; url: string }
  | {
      kind: 'embed';
      mediaAssetId: string | null;
      /** Resolved external URL (from the referenced EMBED asset, or inline). */
      url: string;
      provider: EmbedProvider;
      /**
       * P1b — periodic iframe-reload cadence (ms) carried from the EMBED
       * asset's `embedRefreshSeconds`. Lets a published Slides deck / Power BI
       * report pick up edits on screen. Absent ⇒ no reload (auto-advance only).
       */
      refreshMs?: number;
    }
  | {
      kind: 'stream';
      mediaAssetId: string;
      /**
       * The stream URL the player fetches. For SIGNED_URL auth this is the
       * already-minted short-lived URL; otherwise it is the asset's stored
       * `externalUrl`. Null when the asset is missing/unresolvable — the
       * renderer draws a "missing content" frame for that one placement.
       */
      url: string | null;
      protocol: StreamProtocol;
      /**
       * Resolved auth the player applies to the stream fetch. NEVER contains
       * the raw secret — only a signed URL marker, the exact headers to set,
       * or `{mode:'none'}`. Resolved server-side by the StreamAuthResolver.
       */
      auth: ResolvedStreamAuth;
    };

/**
 * Resolved counterpart of {@link AudioTrack}: the referenced AUDIO asset's
 * id resolved to a (server-signed) URL the player can fetch, with the
 * playback defaults already filled in. `url` is null when the asset is
 * missing/unresolvable — the player simply mounts no audio in that case.
 */
export interface ResolvedAudioTrack {
  mediaAssetId: string;
  url: string | null;
  volume: number;
  loop: boolean;
}

/**
 * A Composition resolved for playback: canvas dimensions plus every
 * placement with its content embedded. The player scales `(canvasW,
 * canvasH)` to the screen and positions each placement by its transform.
 */
export interface ResolvedComposition {
  id: string;
  name: string;
  canvasW: number;
  canvasH: number;
  backgroundColor: string | null;
  placements: ResolvedPlacement[];
  /**
   * Resolved background audio bed, or null when the composition has no
   * track / it could not be resolved. The player mounts a hidden looped
   * `<audio>` for the duration the composition is on screen.
   */
  audioTrack: ResolvedAudioTrack | null;
}
