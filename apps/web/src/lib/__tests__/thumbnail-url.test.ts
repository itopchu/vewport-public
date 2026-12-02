import { describe, expect, it, vi } from 'vitest';
import { resolveThumbnailUrl } from '@/lib/thumbnail-url';

// Deterministic API origin so the `/uploads` prefixing is assertable.
vi.mock('@/lib/env', () => ({
  env: {
    playerUrl: 'http://localhost:3001',
    apiBaseUrl: 'http://localhost:4000/v1',
    appUrl: 'http://localhost:3000',
  },
}));

describe('resolveThumbnailUrl', () => {
  it('returns null for empty input', () => {
    expect(resolveThumbnailUrl(null)).toBeNull();
    expect(resolveThumbnailUrl(undefined)).toBeNull();
    expect(resolveThumbnailUrl('')).toBeNull();
  });

  it('prefixes a relative /uploads thumbnail with the API origin', () => {
    expect(resolveThumbnailUrl('/uploads/thumbnails/x.jpg')).toBe(
      'http://localhost:4000/uploads/thumbnails/x.jpg',
    );
  });

  it('appends a version to a stable /uploads thumbnail (no query)', () => {
    expect(resolveThumbnailUrl('/uploads/thumbnails/x.jpg', '2026-06-21')).toBe(
      'http://localhost:4000/uploads/thumbnails/x.jpg?v=2026-06-21',
    );
  });

  it('passes data/blob URLs through unchanged (never versioned)', () => {
    expect(resolveThumbnailUrl('data:image/png;base64,AAAA', 5)).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(resolveThumbnailUrl('blob:http://x/abc', 5)).toBe('blob:http://x/abc');
  });

  // Regression: the "PNGs don't show in composition previews" bug. A signed
  // media URL (presigned S3/MinIO GET) carries its SigV4 signature in the query
  // string; appending `&v=` invalidated it and the object 403'd. Such URLs must
  // pass through verbatim even when a version is supplied.
  it('does NOT append a version to a URL that already has a query string', () => {
    const presigned =
      'http://localhost:4490/signagecraft/org/o/media/m.webp' +
      '?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc123';
    expect(resolveThumbnailUrl(presigned, '2026-06-21T00:00:00.000Z')).toBe(
      presigned,
    );
  });

  it('appends a version to an absolute thumbnail URL with no query', () => {
    expect(resolveThumbnailUrl('https://cdn.example.com/t.jpg', 7)).toBe(
      'https://cdn.example.com/t.jpg?v=7',
    );
  });

  it('encodes the version value', () => {
    expect(resolveThumbnailUrl('/uploads/t.jpg', 'a b&c')).toBe(
      'http://localhost:4000/uploads/t.jpg?v=a%20b%26c',
    );
  });
});
