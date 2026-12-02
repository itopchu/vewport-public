/**
 * Session 8.0 Track B — public share-page tests.
 *
 * Two cases:
 *   1. Happy path — `resolvePublicShare` returns metadata + playback URL,
 *      the page renders `<video src=>` with the URL.
 *   2. 404 path — `resolvePublicShare` throws an `ApiError(404)`, the
 *      page renders the friendly "share link unavailable" copy.
 *
 * Mocks the recordings-api wrapper wholesale so the test never hits
 * `fetch`. Mocks `next/navigation`'s `useParams` so the dynamic segment
 * is deterministic regardless of the test runner's URL.
 */
import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PublicSharedRecording } from '@vewport/shared-types';

vi.mock('@/lib/recordings-api', () => ({
  resolvePublicShare: vi.fn(),
}));

let routeParams: { token: string } = { token: 'happy-token' };

vi.mock('next/navigation', () => ({
  useParams: <T extends Record<string, string>>(): T =>
    routeParams as unknown as T,
}));

import PublicSharePage from '../page';
import * as recordingsApi from '@/lib/recordings-api';

const resolveMock = recordingsApi.resolvePublicShare as unknown as Mock;

class FakeApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

function makeShared(
  overrides: Partial<PublicSharedRecording['recording']> = {},
  url = 'https://signed.read/share/recording.webm',
): PublicSharedRecording {
  return {
    recording: {
      id: 'rec-1',
      name: 'Spring promo',
      durationMs: 30_000,
      sizeBytes: 5_242_880,
      mimeType: 'video/webm',
      ...overrides,
    },
    playbackUrl: {
      url,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    },
  };
}

function renderPage(): ReturnType<typeof render> {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <PublicSharePage
        params={Promise.resolve({ token: routeParams.token })}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resolveMock.mockReset();
  routeParams = { token: 'happy-token' };
});

afterEach(() => {
  cleanup();
});

describe('PublicSharePage — Session 8.0 Track B', () => {
  it('renders the recording video when the token resolves', async () => {
    const url = 'https://signed.read/share/recording.webm';
    resolveMock.mockResolvedValueOnce(makeShared({}, url));

    const { findByTestId, getByTestId } = renderPage();

    const videoEl = (await findByTestId(
      'public-share-video',
    )) as HTMLVideoElement;
    expect(videoEl.tagName).toBe('VIDEO');
    expect(videoEl.getAttribute('src')).toBe(url);
    // Recording name surfaces in the header.
    expect(getByTestId('public-share-name').textContent).toBe('Spring promo');
  });

  it('renders the friendly error state on 404', async () => {
    resolveMock.mockRejectedValueOnce(
      new FakeApiError(404, 'Share link is invalid or expired'),
    );

    const { findByTestId } = renderPage();

    const errorEl = await findByTestId('public-share-error');
    await waitFor(() => {
      expect(errorEl.textContent).toContain('Share link unavailable');
    });
    expect(errorEl.textContent).toContain('invalid or expired');
  });
});
