import * as fabric from 'fabric';
import {
  DEFAULT_TEXT_FONT_STACK,
  ElementType,
  type TextElementProperties,
} from '@vewport/shared-types';

import { attachElementData } from './BaseElement';

const DEFAULTS: TextElementProperties = {
  name: 'Text',
  x: 100,
  y: 100,
  width: 240,
  height: 60,
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  text: 'Text',
  // Script-covering default stack (Latin → Noto Sans → Noto Sans Arabic →
  // system) so newly created text falls back gracefully for non-Latin
  // glyphs even before the operator picks a script-specific face. Single
  // source of truth in @vewport/shared-types so editor + renderer agree.
  fontFamily: DEFAULT_TEXT_FONT_STACK,
  fontSize: 32,
  fontWeight: 400,
  fontStyle: 'normal',
  textAlign: 'left',
  color: '#111111',
  lineHeight: 1.2,
  letterSpacing: 0,
  backgroundColor: null,
};

/**
 * Tiny breathing room around the rendered glyphs so the bounding box
 * hugs the text without clipping descenders / italic kerning. Visually
 * the box still feels "wraps the text" — this is just glyph slop.
 */
const TEXT_WIDTH_PADDING = 4;
/** Fabric.js requires a positive width; this is what we collapse to
 *  while the user is in the middle of clearing the textbox. */
const MIN_TEXT_WIDTH = 8;

/**
 * Resize the textbox's width to fit its current text content. Called
 * after creation and on every `changed` event during editing. Width is
 * the only thing we recompute — height is owned by fabric (driven by
 * fontSize × lineCount).
 */
function fitTextboxToContent(textbox: fabric.Textbox): void {
  const w = textbox.calcTextWidth() + TEXT_WIDTH_PADDING;
  textbox.set('width', w < MIN_TEXT_WIDTH ? MIN_TEXT_WIDTH : w);
}

export function createTextElement(
  overrides: Partial<TextElementProperties> & { id?: string } = {},
): { object: fabric.Textbox; id: string; props: TextElementProperties } {
  const props: TextElementProperties = { ...DEFAULTS, ...overrides };

  const textbox = new fabric.Textbox(props.text, {
    left: props.x,
    top: props.y,
    width: props.width,
    fontFamily: props.fontFamily,
    fontSize: props.fontSize,
    fontWeight: props.fontWeight,
    fontStyle: props.fontStyle,
    textAlign: props.textAlign,
    fill: props.color,
    lineHeight: props.lineHeight,
    charSpacing: props.letterSpacing,
    angle: props.rotation,
    opacity: props.opacity,
    backgroundColor: props.backgroundColor ?? undefined,
  });

  // Hug the text. Without this, fabric.Textbox keeps its constructor-
  // -supplied width regardless of how short the actual content is, and
  // the selection rectangle visibly floats around the glyphs.
  fitTextboxToContent(textbox);

  // Keep hugging while the user types. fabric fires `changed` on every
  // keystroke during editing.
  textbox.on('changed', () => {
    fitTextboxToContent(textbox);
    textbox.canvas?.requestRenderAll();
  });

  // When the user exits editing mode and the textbox is empty (or
  // only whitespace), drop it. A hollow box left on the canvas serves
  // no purpose and gets in the way of the next click. The removal is
  // deferred to a microtask so fabric finishes its own
  // `editing:exited` cleanup first; otherwise we'd fight its internal
  // textarea-blur sequence.
  textbox.on('editing:exited', () => {
    const v = (textbox.text ?? '').trim();
    if (v.length === 0) {
      const canvas = textbox.canvas;
      if (canvas) {
        Promise.resolve().then(() => {
          canvas.remove(textbox);
          canvas.requestRenderAll();
        });
      }
    }
  });

  const id = attachElementData(textbox, {
    id: overrides.id,
    name: props.name,
    elementType: ElementType.TEXT,
    visible: props.visible,
    locked: props.locked,
  });

  return { object: textbox, id, props };
}
