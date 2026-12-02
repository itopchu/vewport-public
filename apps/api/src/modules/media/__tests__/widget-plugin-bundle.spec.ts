import { looksLikeZip, readZip, ZipReadError } from '../util/zip-reader';
import {
  bundleAssetContentType,
  ManifestValidationError,
  parseManifest,
} from '../util/widget-plugin-manifest';
import { makeZip, goodManifest } from './widget-bundle.fixture';

const OPTS = { maxEntries: 50, maxTotalBytes: 1024 * 1024 };

describe('zip-reader', () => {
  it('detects the PK signature', () => {
    expect(looksLikeZip(makeZip([{ path: 'a.txt', data: Buffer.from('hi') }]))).toBe(true);
    expect(looksLikeZip(Buffer.from('not a zip'))).toBe(false);
  });

  it('reads stored and deflated entries', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.from('stored') },
      { path: 'b.txt', data: Buffer.from('deflated content here'), deflate: true },
    ]);
    const entries = readZip(zip, OPTS);
    expect(entries.map((e) => e.path).sort()).toEqual(['a.txt', 'b.txt']);
    expect(entries.find((e) => e.path === 'b.txt')?.data.toString()).toBe(
      'deflated content here',
    );
  });

  it('rejects a path-traversal entry', () => {
    const zip = makeZip([{ path: '../evil.txt', data: Buffer.from('x') }]);
    expect(() => readZip(zip, OPTS)).toThrow(ZipReadError);
  });

  it('rejects an archive exceeding the total-bytes cap', () => {
    const big = Buffer.alloc(2000, 0x41);
    const zip = makeZip([{ path: 'big.txt', data: big }]);
    expect(() => readZip(zip, { maxEntries: 50, maxTotalBytes: 1000 })).toThrow(
      ZipReadError,
    );
  });

  it('rejects a non-zip buffer', () => {
    expect(() => readZip(Buffer.from('nope'), OPTS)).toThrow(ZipReadError);
  });

  it('rejects deflated data whose actual size disagrees with the archive metadata', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.alloc(1024, 0x41), deflate: true, declaredSize: 1 },
    ]);
    expect(() => readZip(zip, { maxEntries: 2, maxTotalBytes: 1536 })).toThrow(
      ZipReadError,
    );
  });

  it('bounds later inflation by the remaining actual total, not claimed sizes', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.alloc(1024, 0x41) },
      { path: 'b.txt', data: Buffer.alloc(1024, 0x42), deflate: true, declaredSize: 1 },
    ]);
    expect(() => readZip(zip, { maxEntries: 2, maxTotalBytes: 1536 })).toThrow(
      ZipReadError,
    );
  });

  it('rejects a stored entry whose metadata understates its actual size', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.from('actual'), declaredSize: 1 },
    ]);
    expect(() => readZip(zip, OPTS)).toThrow(ZipReadError);
  });

  it('rejects metadata that overstates the actual output', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.from('hi'), deflate: true, declaredSize: 3 },
    ]);
    expect(() => readZip(zip, OPTS)).toThrow(ZipReadError);
  });

  it('accepts mixed stored/deflated content exactly at the total cap', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.from('abcd') },
      { path: 'b.txt', data: Buffer.from('efgh'), deflate: true },
      { path: 'empty.txt', data: Buffer.alloc(0), deflate: true },
    ]);
    const entries = readZip(zip, { maxEntries: 3, maxTotalBytes: 8 });
    expect(entries.map((entry) => entry.data.toString())).toEqual(['abcd', 'efgh', '']);
  });

  it('rejects actual deflated output one byte above the remaining cap', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.from('abcd') },
      { path: 'b.txt', data: Buffer.from('efghi'), deflate: true, declaredSize: 4 },
    ]);
    expect(() => readZip(zip, { maxEntries: 2, maxTotalBytes: 8 })).toThrow(ZipReadError);
  });

  it('allows empty stored and deflated entries with a zero-byte budget', () => {
    const zip = makeZip([
      { path: 'a.txt', data: Buffer.alloc(0) },
      { path: 'b.txt', data: Buffer.alloc(0), deflate: true },
    ]);
    expect(readZip(zip, { maxEntries: 2, maxTotalBytes: 0 })).toHaveLength(2);
  });
});

describe('parseManifest', () => {
  it('accepts a valid manifest', () => {
    const m = parseManifest(Buffer.from(JSON.stringify(goodManifest)));
    expect(m.id).toBe('my.widget');
    expect(m.mode).toBe('sandboxed');
    expect(m.dataNeeds).toEqual(['weather']);
  });

  it('rejects a wrong apiVersion', () => {
    expect(() =>
      parseManifest(Buffer.from(JSON.stringify({ ...goodManifest, apiVersion: 2 }))),
    ).toThrow(ManifestValidationError);
  });

  it('rejects a missing entry on a sandboxed plugin', () => {
    const { entry, ...noEntry } = goodManifest;
    void entry;
    expect(() => parseManifest(Buffer.from(JSON.stringify(noEntry)))).toThrow(
      ManifestValidationError,
    );
  });

  it('rejects an unknown dataNeeds kind', () => {
    expect(() =>
      parseManifest(
        Buffer.from(JSON.stringify({ ...goodManifest, dataNeeds: ['stockmarket'] })),
      ),
    ).toThrow(ManifestValidationError);
  });

  it('rejects an unknown permission', () => {
    expect(() =>
      parseManifest(
        Buffer.from(JSON.stringify({ ...goodManifest, permissions: ['network'] })),
      ),
    ).toThrow(ManifestValidationError);
  });

  it('rejects a non-positive size', () => {
    expect(() =>
      parseManifest(Buffer.from(JSON.stringify({ ...goodManifest, size: { w: 0, h: 10 } }))),
    ).toThrow(ManifestValidationError);
  });

  it('rejects invalid JSON', () => {
    expect(() => parseManifest(Buffer.from('{ not json'))).toThrow(
      ManifestValidationError,
    );
  });
});

describe('bundleAssetContentType', () => {
  it('maps common extensions', () => {
    expect(bundleAssetContentType('index.html')).toContain('text/html');
    expect(bundleAssetContentType('app.js')).toContain('text/javascript');
    expect(bundleAssetContentType('x.png')).toBe('image/png');
    expect(bundleAssetContentType('weird.bin')).toBe('application/octet-stream');
  });
});
