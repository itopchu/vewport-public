import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { withClient } from './withClient';
import type { OptimizedImageVariants } from '@vewport/shared-types';

/**
 * Preview-tier program (W2b): `GET /v1/media/:id/url` now returns
 * `optimizedVariants` alongside `url`/`thumbnailUrl` (SignedMediaUrlsResponseDto).
 * Before this change the hook only carried `url`/`thumbnailUrl` through the
 * TTL refresh, so a card left open past the 1h expiry silently dropped back
 * to whatever variant tier the ORIGINAL page load carried (by then itself
 * expired) — the audit's "icon glyph in long-idle tabs" bug. This spec pins
 * that a fetched manifest is surfaced by the hook, and that it takes over
 * from the caller's `initialOptimizedVariants` once the fetch resolves.
 */

const fetchSignedMediaUrlMock = vi.fn();
vi.mock('@/lib/signed-media-url', () => ({
  fetchSignedMediaUrl: (id: string, signal?: AbortSignal) =>
    fetchSignedMediaUrlMock(id, signal),
  isMediaForbidden: (err: unknown) =>
    err instanceof Error && (err as Error & { status?: number }).status === 403,
  isMediaMissing: (err: unknown) =>
    err instanceof Error && (err as Error & { status?: number }).status === 404,
  SIGNED_MEDIA_URL_REFRESH_LEAD_MS: 60_000,
  signedMediaUrlQueryKey: (mediaId: string) => ['signed-media-url', mediaId] as const,
}));

// eslint-disable-next-line import/first
import { useSignedMediaUrl } from '../useSignedMediaUrl';


function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

const FRESH_VARIANTS: OptimizedImageVariants = {
  webp: { 480: 'https://cdn.example/fresh-480.webp' },
};
const INITIAL_VARIANTS: OptimizedImageVariants = {
  webp: { 480: 'https://cdn.example/initial-480.webp' },
};

describe('useSignedMediaUrl — optimizedVariants passthrough', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders initialOptimizedVariants while the first fetch is in flight', () => {
    const qc = makeClient();
    fetchSignedMediaUrlMock.mockReturnValue(new Promise(() => {})); // never resolves

    const { result } = renderHook(
      () =>
        useSignedMediaUrl('media-1', {
          initialUrl: 'https://cdn.example/original.png',
          initialThumbnailUrl: 'https://cdn.example/thumb.jpg',
          initialOptimizedVariants: INITIAL_VARIANTS,
        }),
      { wrapper: withClient(qc) },
    );

    expect(result.current.optimizedVariants).toEqual(INITIAL_VARIANTS);
  });

  it('replaces the initial variants with the freshly fetched manifest once the refresh resolves', async () => {
    const qc = makeClient();
    fetchSignedMediaUrlMock.mockResolvedValue({
      url: 'https://cdn.example/refreshed.png',
      thumbnailUrl: 'https://cdn.example/refreshed-thumb.jpg',
      optimizedVariants: FRESH_VARIANTS,
      expiresAt: Date.now() + 3_600_000,
    });

    const { result } = renderHook(
      () =>
        useSignedMediaUrl('media-1', {
          initialUrl: 'https://cdn.example/original.png',
          initialThumbnailUrl: 'https://cdn.example/thumb.jpg',
          initialOptimizedVariants: INITIAL_VARIANTS,
        }),
      { wrapper: withClient(qc) },
    );

    await waitFor(() => {
      expect(result.current.optimizedVariants).toEqual(FRESH_VARIANTS);
    });
    expect(result.current.url).toBe('https://cdn.example/refreshed.png');
  });

  it('falls back to undefined when neither the fetch nor the caller supplied a manifest', async () => {
    const qc = makeClient();
    fetchSignedMediaUrlMock.mockResolvedValue({
      url: 'https://cdn.example/video.mp4',
      thumbnailUrl: null,
      expiresAt: Date.now() + 3_600_000,
    });

    const { result } = renderHook(() => useSignedMediaUrl('media-2'), {
      wrapper: withClient(qc),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.optimizedVariants).toBeUndefined();
  });
});
