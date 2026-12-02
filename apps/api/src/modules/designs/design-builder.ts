import {
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  ElementType,
  FABRIC_TEXT_LINE_HEIGHT_MULTIPLIER,
  DesignSpecValidationError,
  parseRenderableDesignSpec,
} from '@vewport/shared-types';
import type { DesignData, RenderableDesignSpecBlock } from '@vewport/shared-types';

/**
 * P3 — the agent design contract. Turns a high-level {@link DesignSpec} (a
 * top-to-bottom stack of typed text / rect blocks) into a valid `DesignData`
 * the shared renderer draws identically in the designer and the player — the
 * SAME Fabric-JSON shape the seed templates + `alert-design.builder` produce
 * (incl. the page colour under BOTH `background` + `backgroundColor`, the
 * loadFromJSON bg-clobber guard). An external AI agent posts blocks; it never
 * has to know Fabric.
 *
 * Image blocks are intentionally NOT rendered here (a design image needs a
 * persisted + signer-aware media URL). Generated images reach a screen through
 * the proven media-placement path instead: `create_media_from_url` →
 * `publish_to_screen { mediaId }`. The endpoint rejects image blocks with that
 * guidance.
 */

const CANVAS_PAD = 120;
const BLOCK_GAP = 40;
const DEFAULT_BG = '#0B0B10';

interface FabricObjectData {
  id: string;
  layerName: string;
  elementType: 'text' | 'rect';
  layerVisible: boolean;
  layerLocked: boolean;
}

interface FabricObject {
  type: 'rect' | 'textbox';
  left: number;
  top: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  angle: number;
  fill: string;
  opacity: number;
  originX: 'left';
  originY: 'top';
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string;
  textAlign?: string;
  lineHeight?: number;
  data: FabricObjectData;
}

interface TextStyle {
  fontSize: number;
  fontWeight: string;
  height: number;
  fill: string;
}

const TEXT_STYLES: Record<'heading' | 'subheading' | 'body', TextStyle> = {
  heading: { fontSize: 96, fontWeight: '800', height: 150, fill: '#FFFFFF' },
  subheading: { fontSize: 56, fontWeight: '700', height: 96, fill: '#E5E7EB' },
  body: { fontSize: 40, fontWeight: '500', height: 120, fill: '#CBD5E1' },
};

/** A block type the design builder can render (image is handled elsewhere). */
export type RenderableBlock = RenderableDesignSpecBlock;

function makeText(
  id: string,
  left: number,
  top: number,
  width: number,
  height: number,
  text: string,
  style: TextStyle,
  align: 'left' | 'center' | 'right',
  color: string | undefined,
): FabricObject {
  return {
    type: 'textbox',
    left,
    top,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: color ?? style.fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text,
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: style.fontSize,
    fontWeight: style.fontWeight,
    textAlign: align,
    lineHeight: 1.2,
    data: {
      id,
      layerName: text.slice(0, 24) || 'Text',
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

function makeRect(
  id: string,
  left: number,
  top: number,
  width: number,
  height: number,
  fill: string,
): FabricObject {
  return {
    type: 'rect',
    left,
    top,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    data: {
      id,
      layerName: 'Rectangle',
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

/**
 * Build a `DesignData` from a renderable spec (text + rect blocks). Stacks
 * blocks top-to-bottom with padding; deterministic for a given spec.
 */
export function buildDesignFromSpec(spec: {
  width?: number;
  height?: number;
  background?: string;
  blocks: RenderableBlock[];
}): DesignData {
  const normalized = parseRenderableDesignSpec({ name: 'Preview', ...spec });
  const width = normalized.width ?? 1920;
  const height = normalized.height ?? 1080;
  const background = normalized.background ?? DEFAULT_BG;
  const scale = Math.min(width / 1920, height / 1080);
  const padding = CANVAS_PAD * scale;
  const gap = BLOCK_GAP * scale;
  const contentW = width - padding * 2;

  const objects: FabricObject[] = [];
  let cursorY = padding;
  const assertFits = (blockHeight: number, index: number): void => {
    if (cursorY + blockHeight > height - padding + 0.000001) {
      throw new DesignSpecValidationError('Block ' + index + ' exceeds the available canvas height; shorten the text, reduce blocks/rectangle heights or use a taller canvas.');
    }
  };
  normalized.blocks.forEach((block, i) => {
    const id = 'spec-' + String(i);
    if (block.type === 'rect') {
      const h = block.height ?? 120 * scale;
      assertFits(h, i);
      objects.push(makeRect(id, padding, cursorY, contentW, h, block.color));
      cursorY += h + gap;
      return;
    }
    const base = TEXT_STYLES[block.type];
    const fontSize = base.fontSize * scale;
    const explicitLineHeight = Math.ceil(block.text.split('\n').length * fontSize * 1.2 * FABRIC_TEXT_LINE_HEIGHT_MULTIPLIER);
    const style = { ...base, fontSize, height: Math.max(base.height * scale, explicitLineHeight) };
    assertFits(style.height, i);
    objects.push(
      makeText(
        id,
        padding,
        cursorY,
        contentW,
        style.height,
        block.text,
        style,
        block.align ?? 'center',
        block.color,
      ),
    );
    cursorY += style.height + gap;
  });

  return {
    version: DESIGN_DATA_VERSION,
    width,
    height,
    backgroundColor: background,
    canvasJSON: {
      version: '6.0.0',
      // Page colour under BOTH keys (the loadFromJSON bg-clobber guard).
      background,
      backgroundColor: background,
      objects,
    },
    layerConfig: objects.map((o) => ({
      id: o.data.id,
      name: o.data.layerName,
      type: o.type === 'textbox' ? ElementType.TEXT : ElementType.SHAPE,
      visible: true,
      locked: false,
    })),
    animationConfig: {},
    metadata: {
      lastModified: new Date().toISOString(),
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}
