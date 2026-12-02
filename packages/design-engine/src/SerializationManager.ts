import type * as fabric from 'fabric';
import {
  DEFAULT_BACKGROUND_COLOR,
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  type DesignAnimations,
  type DesignData,
  type LayerNode,
} from '@vewport/shared-types';

import type { LayerManager } from './LayerManager';

export interface SerializationManagerOptions {
  /** Optional clock override for deterministic test output. */
  now?: () => Date;
}

export class SerializationManager {
  private readonly now: () => Date;

  constructor(
    private readonly canvas: fabric.Canvas,
    private readonly layers: LayerManager,
    options: SerializationManagerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  serialize(
    width: number,
    height: number,
    animations: DesignAnimations | null = null,
  ): DesignData {
    const canvasJSON = this.canvas.toObject(['data']) as Record<string, unknown>;
    // `previewElementStyle` (DesignEngine) stashes a transient
    // `previewStyle` sidecar on `object.data` so DOM renderers can show
    // mid-scrub animation state. It is editor-only preview chrome and
    // must never be written to the saved design — a serialize() that
    // fires mid-scrub (autosave) would otherwise persist the previewed
    // styling and ship it to the player. Strip it from every serialized
    // object (recursively through group children) here, at the
    // serialization boundary, so it can never leak regardless of caller.
    stripPreviewStyle(canvasJSON);
    const layerConfig: LayerNode[] = this.layers.getLayerTree();
    const backgroundColor =
      typeof this.canvas.backgroundColor === 'string'
        ? this.canvas.backgroundColor
        : DEFAULT_BACKGROUND_COLOR;

    return {
      version: DESIGN_DATA_VERSION,
      width,
      height,
      backgroundColor,
      canvasJSON,
      layerConfig,
      animationConfig: {},
      animations,
      metadata: {
        lastModified: this.now().toISOString(),
        engineVersion: DESIGN_ENGINE_VERSION,
      },
    };
  }

  async deserialize(data: DesignData): Promise<void> {
    if (data.version !== DESIGN_DATA_VERSION) {
      throw new Error(
        `SerializationManager: unsupported DesignData version ${data.version}. ` +
          `Engine ${DESIGN_ENGINE_VERSION} supports version ${DESIGN_DATA_VERSION}.`,
      );
    }
    this.canvas.setDimensions({ width: data.width, height: data.height });
    await this.canvas.loadFromJSON(data.canvasJSON);
    // `backgroundColor` is the design's serialized page colour: the value
    // serialize() reads back out and the fill the editor's artboardGuide page
    // rect mirrors. It is NOT a painted canvas-wide backdrop in the editor —
    // DesignEngine suppresses Fabric's _renderBackground so the grey CSS
    // pasteboard shows around the framed page. Keeping the property here means
    // the round-trip and the player (both read the value, not the paint) are
    // unchanged.
    //
    // This assignment MUST run AFTER loadFromJSON, never before. Fabric v6's
    // `loadFromJSON` OVERWRITES `canvas.backgroundColor` (to undefined) when
    // the parsed JSON has no `background` key. Seed-template designs store the
    // page colour ONLY at the top-level `data.backgroundColor` (it is absent
    // from `canvasJSON`), so loading first then re-asserting is the only order
    // that survives that wipe — otherwise the editor paints the default page
    // colour and the next serialize()/autosave writes that wrong colour back to
    // the DB. (Fabric-saved designs embed the colour inside `canvasJSON` and
    // round-trip either way; this fixes the seed-template path.)
    this.canvas.backgroundColor = data.backgroundColor;
    this.canvas.requestRenderAll();
  }

  async exportAsImage(
    format: 'png' | 'jpeg',
    quality = 0.92,
    multiplier = 1,
  ): Promise<Blob> {
    const dataUrl = this.canvas.toDataURL({
      format,
      quality,
      multiplier,
    });
    // In a jsdom test environment `fetch` may be undefined; guard so
    // callers get a clear, early failure instead of a cryptic one.
    if (typeof fetch !== 'function') {
      throw new Error(
        'exportAsImage requires a browser environment with window.fetch; ' +
          'run this path in the Designer UI, not in unit tests.',
      );
    }
    const res = await fetch(dataUrl);
    return await res.blob();
  }

  exportAsSVG(): string {
    return this.canvas.toSVG();
  }
}

/**
 * Recursively strip the editor-only `previewStyle` sidecar (written by
 * `DesignEngine.previewElementStyle`) out of a serialized Fabric scene
 * graph. Operates on the serialized blob node only.
 *
 * Fabric's `toObject(['data'])` copies the `data` property by reference
 * rather than deep-cloning it, so the serialized node's `data` is the
 * SAME object the live Fabric element carries. We therefore must not
 * mutate it in place — that would erase the live preview sidecar and
 * stop the on-canvas scrub. Instead we replace the node's `data` with a
 * shallow clone that omits `previewStyle`, leaving the live object's
 * sidecar untouched. All other `data` fields (id, layerName,
 * elementType, etc.) are load-bearing for the round trip and preserved.
 *
 * Fabric serializes a group's children under `objects` (the same key
 * the top-level canvas JSON uses), so we walk that array on every node.
 */
function stripPreviewStyle(node: Record<string, unknown>): void {
  const data = node.data;
  if (data && typeof data === 'object' && 'previewStyle' in data) {
    const clone: Record<string, unknown> = { ...(data as Record<string, unknown>) };
    delete clone.previewStyle;
    node.data = clone;
  }
  const children = node.objects;
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child && typeof child === 'object') {
        stripPreviewStyle(child as Record<string, unknown>);
      }
    }
  }
}
