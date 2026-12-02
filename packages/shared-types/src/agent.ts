/**
 * P3 — the agent-facing content contract.
 *
 * External AI agents don't know Fabric.js. Instead of raw `canvasJSON`, an agent
 * posts a high-level {@link DesignSpec} (a stacked list of typed blocks) to
 * `POST /v1/designs/from-spec`; the server's design-builder lays it out into a
 * valid `DesignData` (the same Fabric-JSON shape the seed templates produce) and
 * persists it as a normal Design. Shared so the API DTO, the web client, and the
 * Vewport MCP server all speak the same shape.
 */

import type { PaginatedResult } from './api';
import type { MediaType } from './enums';
import type { PaginatedMediaAssets } from './media';

/** A single heading / body / image / rectangle block in a {@link DesignSpec}. */
export type DesignSpecBlock =
  | {
      type: 'heading' | 'subheading' | 'body';
      text: string;
      /** Horizontal alignment (default `center`). */
      align?: 'left' | 'center' | 'right';
      /** Text colour as a hex string (e.g. `#FFFFFF`). Defaults by block type. */
      color?: string;
    }
  | {
      type: 'image';
      /** Reference an existing media asset by id … */
      mediaId?: string;
      /** … or a public image URL to import first, then place. */
      url?: string;
      /** How the image fills its box (default `contain`). */
      fit?: 'cover' | 'contain' | 'fill';
    }
  | {
      type: 'rect';
      /** Fill colour as a hex string. */
      color: string;
      /** Explicit block height in px; default 120 at 1920×1080, scaled with the canvas. */
      height?: number;
    };

/** Lean screen shape returned by `GET /v1/agent/screens` (a publish target). */
export interface AgentScreenSummary {
  id: string;
  name: string;
  slug: string;
  status: string;
  currentPlaylistId: string | null;
}

/** Lean media shape returned by `GET /v1/agent/media`. */
export interface AgentMediaSummary {
  id: string;
  name: string;
  mediaType: string;
  width: number | null;
  height: number | null;
}

/** One bounded discovery request; follow `meta.totalPages` for later screens. */
export interface AgentScreenListQuery {
  page?: number;
  pageSize?: number;
  search?: string;
}

/** Pass `meta.nextCursor` unchanged, retaining the same search/type filters. */
export interface AgentMediaListQuery {
  cursor?: string;
  pageSize?: number;
  q?: string;
  mediaType?: MediaType;
}

export type AgentScreenPage = PaginatedResult<AgentScreenSummary>;

export interface AgentMediaPage {
  data: AgentMediaSummary[];
  meta: PaginatedMediaAssets['meta'];
}

/** Lean reference returned by the agent create endpoints. */
export interface AgentRef {
  id: string;
  name: string;
}

/** Body of `POST /v1/designs/from-spec`. */
export interface DesignSpec {
  name: string;
  /** Canvas width in px (default 1920). */
  width?: number;
  /** Canvas height in px (default 1080). */
  height?: number;
  /** Page background as a hex string (default `#0B0B10`). */
  background?: string;
  /** Top-to-bottom stack of blocks, auto-laid-out with padding. */
  blocks: DesignSpecBlock[];
}
