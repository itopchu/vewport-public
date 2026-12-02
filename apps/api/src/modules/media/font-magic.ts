import type { OrgFontFormat } from '@vewport/shared-types';

/**
 * Font container magic-byte sniffing (ADR 179).
 *
 * Uploaded fonts are a PARSED BINARY attack surface — unlike images/video we
 * do NOT transcode them, so the one thing we owe the fleet is a hard gate that
 * the bytes are actually a font container and not (say) an executable renamed
 * `brand.woff2`. This reads only the 4-byte `sfnt`/WOFF signature at offset 0;
 * it does NOT parse the font tables (no third-party font parser in the trust
 * boundary). Both the synchronous upload path (`MediaService.create`, which has
 * the buffer and can 400 immediately) and the async worker path
 * (`MediaProcessor`, which covers presigned direct-to-S3 uploads the API never
 * buffered) call {@link detectFontFormat}.
 *
 * Signatures (all at byte offset 0):
 *   - woff2 → `wOF2`               (0x77 0x4F 0x46 0x32)
 *   - woff  → `wOFF`               (0x77 0x4F 0x46 0x46)
 *   - otf   → `OTTO`               (0x4F 0x54 0x54 0x4F)  — CFF/PostScript outlines
 *   - ttf   → 0x00010000           (sfnt version 1.0, TrueType outlines)
 *           | `true`               (0x74 0x72 0x75 0x65)  — legacy Apple TrueType
 *           | `ttcf`               (0x74 0x74 0x63 0x66)  — TrueType Collection
 *
 * A `.otf` reported by the browser can legitimately carry EITHER an `OTTO`
 * (CFF) OR a `0x00010000` (TrueType-outline OpenType) signature; we classify by
 * the ACTUAL signature, not the claimed extension, so both are accepted and
 * bucketed by what the bytes really are.
 */

const SIG_WOFF2 = 'wOF2';
const SIG_WOFF = 'wOFF';
const SIG_OTTO = 'OTTO';
const SIG_TRUE = 'true';
const SIG_TTCF = 'ttcf';

/**
 * Return the detected {@link OrgFontFormat} for a font container, or `null`
 * when the leading bytes match no known font signature. `null` is the caller's
 * cue to reject the upload (400 sync / mark FAILED async).
 */
export function detectFontFormat(buffer: Buffer): OrgFontFormat | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;

  const ascii = buffer.toString('latin1', 0, 4);
  if (ascii === SIG_WOFF2) return 'woff2';
  if (ascii === SIG_WOFF) return 'woff';
  if (ascii === SIG_OTTO) return 'otf';
  if (ascii === SIG_TRUE || ascii === SIG_TTCF) return 'ttf';

  // sfnt version 1.0 (0x00010000) — TrueType outlines. Read as a big-endian
  // uint32 so a false 'true'/'OTTO' ASCII coincidence can't reach here.
  if (buffer.readUInt32BE(0) === 0x00010000) return 'ttf';

  return null;
}

/**
 * Map a canonical font MIME (as stored on the media row) to its
 * {@link OrgFontFormat}, for building the {@link OrgFont} response without
 * re-reading the bytes. Returns `null` for a non-font MIME.
 */
export function fontFormatFromMime(mime: string): OrgFontFormat | null {
  switch (mime) {
    case 'font/woff2':
      return 'woff2';
    case 'font/woff':
      return 'woff';
    case 'font/ttf':
      return 'ttf';
    case 'font/otf':
      return 'otf';
    default:
      return null;
  }
}
