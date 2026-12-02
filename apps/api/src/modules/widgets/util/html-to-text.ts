/**
 * Minimal HTML → plaintext helper for RSS item snippets. No DOM parser
 * required — this is a best-effort strip for preview text, not a security
 * boundary (feeds are rendered through a sandboxed iframe at the widget
 * layer, not via innerHTML).
 */
const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

export function htmlToText(input: string, maxLength = 240): string {
  if (!input) return '';
  let out = input;
  // Drop <script> + <style> blocks entirely so their contents don't leak in.
  out = out.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '');
  // Strip remaining tags.
  out = out.replace(/<[^>]+>/g, ' ');
  // Decode common entities (numeric + named).
  out = out.replace(/&[#a-zA-Z0-9]+;/g, (match) => {
    if (ENTITIES[match]) return ENTITIES[match];
    const numMatch = match.match(/&#(\d+);/);
    if (numMatch) return String.fromCharCode(Number(numMatch[1]));
    const hexMatch = match.match(/&#x([0-9a-fA-F]+);/);
    if (hexMatch) return String.fromCharCode(parseInt(hexMatch[1]!, 16));
    return ' ';
  });
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > maxLength) return out.slice(0, maxLength - 1).trimEnd() + '…';
  return out;
}

export function extractFirstImage(input: string): string | null {
  if (!input) return null;
  const match = input.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match?.[1] ?? null;
}
