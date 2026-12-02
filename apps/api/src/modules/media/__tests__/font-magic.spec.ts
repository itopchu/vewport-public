import { detectFontFormat, fontFormatFromMime } from '../font-magic';

/** Build a buffer whose first 4 bytes are `sig` (ASCII) + `padLen` filler. */
function withSignature(sig: string, padLen = 12): Buffer {
  return Buffer.concat([Buffer.from(sig, 'latin1'), Buffer.alloc(padLen, 0)]);
}

describe('detectFontFormat — magic bytes', () => {
  it('detects woff2 by the wOF2 signature', () => {
    expect(detectFontFormat(withSignature('wOF2'))).toBe('woff2');
  });

  it('detects woff by the wOFF signature', () => {
    expect(detectFontFormat(withSignature('wOFF'))).toBe('woff');
  });

  it('detects otf by the OTTO (CFF) signature', () => {
    expect(detectFontFormat(withSignature('OTTO'))).toBe('otf');
  });

  it('detects ttf by the 0x00010000 sfnt version', () => {
    const buf = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    expect(detectFontFormat(buf)).toBe('ttf');
  });

  it("detects ttf by the legacy 'true' signature", () => {
    expect(detectFontFormat(withSignature('true'))).toBe('ttf');
  });

  it("detects a TrueType collection by the 'ttcf' signature as ttf", () => {
    expect(detectFontFormat(withSignature('ttcf'))).toBe('ttf');
  });

  it('rejects non-font bytes (returns null)', () => {
    // A PNG header, a plain text blob, and a too-short buffer are all NOT fonts.
    expect(detectFontFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBeNull();
    expect(detectFontFormat(Buffer.from('this is definitely not a font', 'utf8'))).toBeNull();
    expect(detectFontFormat(Buffer.from([0x00, 0x01, 0x00]))).toBeNull(); // < 4 bytes
    expect(detectFontFormat(Buffer.alloc(0))).toBeNull();
  });

  it('does not misread a 0x00010001 (non-1.0) sfnt version as ttf', () => {
    const buf = Buffer.from([0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
    expect(detectFontFormat(buf)).toBeNull();
  });
});

describe('fontFormatFromMime', () => {
  it('maps canonical font MIMEs to their format', () => {
    expect(fontFormatFromMime('font/woff2')).toBe('woff2');
    expect(fontFormatFromMime('font/woff')).toBe('woff');
    expect(fontFormatFromMime('font/ttf')).toBe('ttf');
    expect(fontFormatFromMime('font/otf')).toBe('otf');
  });

  it('returns null for a non-font MIME', () => {
    expect(fontFormatFromMime('image/png')).toBeNull();
    expect(fontFormatFromMime('application/x-font-ttf')).toBeNull(); // non-canonical
  });
});
