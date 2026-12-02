import type { DesignSpec, DesignSpecBlock } from './agent';

/** Fixed agent format bounds shared by API, pure builder and local MCP inputs. */
export const DESIGN_SPEC_LIMITS = {
  nameLength: 255,
  textLength: 4000,
  blockCount: 40,
  minWidth: 320,
  maxWidth: 7680,
  minHeight: 240,
  maxHeight: 4320,
} as const;

// Explicit case ranges survive JSON Schema export, whose pattern has no flags.
export const DESIGN_SPEC_HEX_COLOR = /^#(?:[\dA-Fa-f]{3}|[\dA-Fa-f]{4}|[\dA-Fa-f]{6}|[\dA-Fa-f]{8})$/;
export type RenderableDesignSpecBlock = Exclude<DesignSpecBlock, { type: 'image' }>;
export type RenderableDesignSpec = Omit<DesignSpec, 'blocks'> & { blocks: RenderableDesignSpecBlock[] };

export class DesignSpecValidationError extends Error {
  constructor(message: string) { super(message); this.name = 'DesignSpecValidationError'; }
}

/** Validate unknown JSON and return only supported fields; never echo private input in errors. */
export function parseRenderableDesignSpec(value: unknown): RenderableDesignSpec {
  const object = (input: unknown, at: string): Record<string, unknown> => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DesignSpecValidationError(at + ' must be an object.');
    return input as Record<string, unknown>;
  };
  const root = object(value, 'Design spec');
  const text = (input: unknown, at: string, limit: number): string => {
    if (typeof input !== 'string' || !input.trim() || input.length > limit) {
      throw new DesignSpecValidationError(at + ' must be non-blank text of at most ' + limit + ' UTF-16 code units.');
    }
    return input;
  };
  const dimension = (input: unknown, at: string, min: number, max: number): number | undefined => {
    if (input === undefined) return undefined;
    if (typeof input !== 'number' || !Number.isInteger(input) || input < min || input > max) {
      throw new DesignSpecValidationError(at + ' must be an integer from ' + min + ' to ' + max + '.');
    }
    return input;
  };
  const color = (input: unknown, at: string): string => {
    if (typeof input !== 'string' || input.length > 32 || !DESIGN_SPEC_HEX_COLOR.test(input)) {
      throw new DesignSpecValidationError(at + ' must be a hex color (#RGB, #RGBA, #RRGGBB or #RRGGBBAA).');
    }
    return input;
  };
  const name = text(root.name, 'Design name', DESIGN_SPEC_LIMITS.nameLength).trim();
  const width = dimension(root.width, 'Canvas width', DESIGN_SPEC_LIMITS.minWidth, DESIGN_SPEC_LIMITS.maxWidth);
  const height = dimension(root.height, 'Canvas height', DESIGN_SPEC_LIMITS.minHeight, DESIGN_SPEC_LIMITS.maxHeight);
  const background = root.background === undefined ? undefined : color(root.background, 'Background');
  if (!Array.isArray(root.blocks) || root.blocks.length < 1 || root.blocks.length > DESIGN_SPEC_LIMITS.blockCount) {
    throw new DesignSpecValidationError('A design spec needs 1–' + DESIGN_SPEC_LIMITS.blockCount + ' blocks.');
  }
  const blocks: RenderableDesignSpecBlock[] = root.blocks.map((input: unknown, index: number): RenderableDesignSpecBlock => {
    const at = 'Block ' + index;
    const block = object(input, at);
    if (block.type === 'image') throw new DesignSpecValidationError(at + ': image blocks are unsupported here; import the image as media instead.');
    if (block.type === 'heading' || block.type === 'subheading' || block.type === 'body') {
      if (Object.keys(block).some(key => !['type', 'text', 'align', 'color'].includes(key))) throw new DesignSpecValidationError(at + ' has unsupported fields.');
      const align = block.align;
      if (align !== undefined && align !== 'left' && align !== 'center' && align !== 'right') throw new DesignSpecValidationError(at + ': align must be left, center or right.');
      const content = text(block.text, at + ' text', DESIGN_SPEC_LIMITS.textLength)
        .replace(/\r\n?|\u0085|\u2028|\u2029/g, '\n').split('\u000b').join('\n').split('\u000c').join('\n');
      return { type: block.type, text: content,
        ...(align === undefined ? {} : { align }), ...(block.color === undefined ? {} : { color: color(block.color, at + ' color') }) };
    }
    if (block.type === 'rect') {
      if (Object.keys(block).some(key => !['type', 'height', 'color'].includes(key))) throw new DesignSpecValidationError(at + ' has unsupported fields.');
      const blockHeight = block.height;
      if (blockHeight !== undefined && (typeof blockHeight !== 'number' || !Number.isFinite(blockHeight) || blockHeight <= 0 || blockHeight > DESIGN_SPEC_LIMITS.maxHeight)) {
        throw new DesignSpecValidationError(at + ': rectangle height must be finite, positive and at most ' + DESIGN_SPEC_LIMITS.maxHeight + '.');
      }
      return { type: 'rect', color: color(block.color, at + ' color'), ...(blockHeight === undefined ? {} : { height: blockHeight }) };
    }
    throw new DesignSpecValidationError(at + ': unsupported block type.');
  });
  return { name, blocks, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }), ...(background === undefined ? {} : { background }) };
}
