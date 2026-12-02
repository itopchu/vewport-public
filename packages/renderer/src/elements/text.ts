import { DEFAULT_TEXT_FONT_STACK, FABRIC_TEXT_LINE_HEIGHT_MULTIPLIER } from '@vewport/shared-types';
import { applyBox, resolveBox } from '../box';
import { resolveSvgFill } from '../fill';
import type { FabricTextbox } from '../types';

/**
 * Renders Textbox / IText / Text into an absolutely-positioned `<div>`.
 * Multi-line text preserved via `white-space: pre-wrap`; styled-range
 * (Fabric `styles` prop) support is deferred to Phase 5 — the base text
 * still renders correctly, just without per-character overrides.
 */
export function renderTextElement(obj: FabricTextbox): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'text';
  patchTextElement(el, obj);
  return el;
}

export function patchTextElement(el: HTMLElement, obj: FabricTextbox): void {
  const box = resolveBox(obj);
  applyBox(el, box);

  el.textContent = obj.text ?? '';
  // Default must match the design-engine TextElement default so unset
  // text renders identically in the editor and on screen. Single source
  // of truth in @vewport/shared-types.
  el.style.fontFamily = obj.fontFamily ?? DEFAULT_TEXT_FONT_STACK;
  el.style.fontSize = `${obj.fontSize ?? 16}px`;
  el.style.fontWeight = String(obj.fontWeight ?? 400);
  el.style.fontStyle = obj.fontStyle ?? 'normal';
  el.style.textAlign = obj.textAlign ?? 'left';
  // `color` cannot render a CSS gradient, so a gradient text fill collapses to
  // its first stop's solid colour (via resolveSvgFill) instead of stringifying
  // to '[object Object]'. Solid string fills pass through unchanged.
  el.style.color = resolveSvgFill(obj.fill, '#000');
  // Fabric's rendered line box is fontSize × lineHeight × 1.13 (its
  // internal `_fontSizeMult`). CSS unitless line-height is only
  // fontSize × value, so without the 1.13 factor multi-line text is
  // ~13% tighter on screen than in the editor (WYSIWYG drift). Match
  // Fabric so the editor preview equals the player output.
  el.style.lineHeight = String((obj.lineHeight ?? 1.2) * FABRIC_TEXT_LINE_HEIGHT_MULTIPLIER);
  el.style.letterSpacing = obj.charSpacing
    ? `${(obj.charSpacing / 1000) * (obj.fontSize ?? 16)}px`
    : '0';
  el.style.whiteSpace = 'pre-wrap';
  el.style.overflow = 'hidden';

  const decorations: string[] = [];
  if (obj.underline) decorations.push('underline');
  if (obj.linethrough) decorations.push('line-through');
  if (obj.overline) decorations.push('overline');
  el.style.textDecoration = decorations.join(' ');

  if (obj.textBackgroundColor) {
    el.style.backgroundColor = obj.textBackgroundColor;
  } else {
    el.style.backgroundColor = '';
  }
}
