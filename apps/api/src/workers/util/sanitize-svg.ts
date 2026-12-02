/**
 * Strip active/dangerous content from an SVG before it is served.
 *
 * SVGs are accepted into the media library and served back from the CDN. An SVG
 * is an XML document that can carry `<script>`, inline `on*` event handlers,
 * `<foreignObject>` (arbitrary embedded HTML), `javascript:` URIs, and XML
 * `DOCTYPE`/`ENTITY` declarations (XXE). Rendered inside an `<img>`/CSS
 * background these never execute, but a direct top-level navigation to the
 * stored object would — so we neutralise them at ingest. The CDN is a separate
 * origin from the app (limiting cookie theft), so this is defence in depth.
 *
 * This is a conservative textual strip, not a full XML parser: it removes the
 * known execution vectors rather than re-serialising a sanitised DOM (which
 * would pull jsdom/DOMPurify into the worker). It errs toward removing too much
 * — a stripped SVG still renders as a static image. Returns the cleaned bytes
 * (identical buffer when nothing matched).
 */
export function sanitizeSvg(input: Buffer): Buffer {
  const original = input.toString('utf8');
  let svg = original;

  // XML DOCTYPE / ENTITY declarations (XXE / billion-laughs vectors).
  svg = svg.replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  svg = svg.replace(/<!ENTITY[\s\S]*?>/gi, '');

  // <script> blocks (closed, self-closing, or unclosed-to-EOF).
  svg = svg.replace(/<script[\s\S]*?<\/script\s*>/gi, '');
  svg = svg.replace(/<script\b[^>]*>/gi, '');

  // <foreignObject> can host arbitrary HTML (incl. <script>, iframes).
  svg = svg.replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '');
  svg = svg.replace(/<foreignObject\b[^>]*>/gi, '');

  // Inline event handlers: on...="..." / '...' / unquoted.
  svg = svg.replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '');
  svg = svg.replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '');
  svg = svg.replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '');

  // Dangerous URI schemes in href / xlink:href / src.
  svg = svg.replace(
    /\b(href|xlink:href|src)\s*=\s*"\s*(?:javascript|vbscript):[^"]*"/gi,
    '$1="#"',
  );
  svg = svg.replace(
    /\b(href|xlink:href|src)\s*=\s*'\s*(?:javascript|vbscript):[^']*'/gi,
    "$1='#'",
  );
  // data: URIs that smuggle HTML/scripts (keep data:image/* — those are inert).
  svg = svg.replace(
    /\b(href|xlink:href|src)\s*=\s*"\s*data:text\/html[^"]*"/gi,
    '$1="#"',
  );
  svg = svg.replace(
    /\b(href|xlink:href|src)\s*=\s*'\s*data:text\/html[^']*'/gi,
    "$1='#'",
  );

  return svg === original ? input : Buffer.from(svg, 'utf8');
}
