import { DEFAULT_TEXT_FONT_STACK } from '@vewport/shared-types';

/**
 * The script-covering + system fallback tail shared by every curated font
 * option, derived from the single-source default stack (Inter, 'Noto Sans',
 * 'Noto Sans Arabic', system-ui, Arial, sans-serif) by dropping its primary
 * family. Appending it to an org (or curated) primary means a glyph the picked
 * face lacks still degrades gracefully through Noto → system rather than tofu.
 */
const FALLBACK_TAIL = DEFAULT_TEXT_FONT_STACK.split(',')
  .slice(1)
  .map((s) => s.trim())
  .join(', ');

/**
 * Build the persisted `fontFamily` CSS stack for an org-uploaded brand family
 * (ADR 179): the quoted family name + the shared fallback tail. The family is
 * always single-quoted (arbitrary operator-supplied name) with any embedded
 * quotes stripped so the stack can't break the CSS value.
 */
export function orgFontStack(family: string): string {
  const safe = family.replace(/['"]/g, '').trim();
  return `'${safe}', ${FALLBACK_TAIL}`;
}
