/**
 * Session 7.4 Track B — Recording detail page tests.
 *
 * Covers the two playback paths the detail page must distinguish:
 *   1. status === 'ready' → `<video>` mounts with the presigned URL.
 *   2. status !== 'ready' → "Recording is …" banner replaces the player.
 *
 * Both queries (`getRecording` and `getRecordingPlaybackUrl`) live in
 * the recordings-api wrapper, which we mock wholesale. We also mock
 * `next/link` and `next/navigation` so the client component doesn't
 * trip over Next's runtime in jsdom.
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
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../../../messages/en.json';
import {
  OrgRole,
  type AuthOrganization,
  type PreviewRecording,
} from '@vewport/shared-types';

vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('@/lib/recordings-api', () => ({
  listRecordings: vi.fn(),
  deleteRecording: vi.fn(),
  getRecording: vi.fn(),
  getRecordingPlaybackUrl: vi.fn(),
  getRecordingThumbnailUrl: vi.fn(),
  getRecordingManifestUrl: vi.fn(),
  createShareToken: vi.fn(),
}));

/**
 * Session 8.1 Track A — capture every dynamic `import('hls.js')` so
 * the test can assert that hls.js is mounted (and only when the page
 * decides HLS is the right source). The mock builds a tiny stub
 * surface that mirrors the methods `mountHlsSource()` actually calls.
 */
const hlsCtorCalls: Array<{
  loadedSource?: string;
  attachedTo?: HTMLVideoElement;
  destroyed: boolean;
}> = [];
class MockHls {
  static isSupported(): boolean {
    return true;
  }
  private callRecord = (() => {
    const rec = { destroyed: false } as {
      loadedSource?: string;
      attachedTo?: HTMLVideoElement;
      destroyed: boolean;
    };
    hlsCtorCalls.push(rec);
    return rec;
  })();
  loadSource(url: string): void {
    this.callRecord.loadedSource = url;
  }
  attachMedia(el: HTMLVideoElement): void {
    this.callRecord.attachedTo = el;
  }
  destroy(): void {
    this.callRecord.destroyed = true;
  }
}
vi.mock('hls.js', () => ({ default: MockHls }));

vi.mock('next/link', () => {
  const Link = React.forwardRef<HTMLAnchorElement, React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }>(
    ({ href, children, ...rest }, ref) => (
      <a ref={ref} href={href} {...rest}>
        {children}
      </a>
    ),
  );
  Link.displayName = 'NextLinkMock';
  return { default: Link };
});

const pushMock = vi.fn();
let routeParams: { id: string } = { id: 'r-1' };

vi.mock('next/navigation', () => ({
  useRouter: (): { push: Mock; replace: Mock; back: Mock } => ({
    push: pushMock,
    replace: vi.fn(),
    back: vi.fn(),
  }),
  useParams: <T extends Record<string, string>>(): T =>
    routeParams as unknown as T,
}));

interface AuthStoreState {
  activeOrgId: string | null;
  organizations: AuthOrganization[];
}

let authState: AuthStoreState = {
  activeOrgId: 'org-1',
  organizations: [],
};

vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (state: AuthStoreState) => T): T =>
    selector(authState),
}));

import RecordingDetailPage from '../page';
import * as recordingsApi from '@/lib/recordings-api';

const getRecordingMock = recordingsApi.getRecording as unknown as Mock;
const getRecordingPlaybackUrlMock =
  recordingsApi.getRecordingPlaybackUrl as unknown as Mock;
const getRecordingThumbnailUrlMock =
  recordingsApi.getRecordingThumbnailUrl as unknown as Mock;
const getRecordingManifestUrlMock =
  recordingsApi.getRecordingManifestUrl as unknown as Mock;

function makeOrg(role: OrgRole): AuthOrganization {
  return {
    id: 'org-1',
    name: 'Acme',
    slug: 'acme',
    plan: 'professional',
    role,
  } as unknown as AuthOrganization;
}

function makeRecording(
  overrides: Partial<PreviewRecording>,
): PreviewRecording {
  return {
    id: 'r-1',
    organizationId: 'org-1',
    designerUserId: 'user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    name: 'Spring promo',
    targetScreenIds: ['screen-1'],
    source: 'designer_preview',
    screenId: null,
    startedAt: '2026-04-25T12:00:00.000Z',
    endedAt: '2026-04-25T12:00:30.000Z',
    durationMs: 30000,
    sizeBytes: 5_242_880,
    mimeType: 'video/webm;codecs=vp9',
    storageKey: 'org-1/r-1.webm',
    thumbnailStorageKey: null,
    hlsManifestKey: null,
    transcodeStatus: null,
    status: 'ready',
    createdAt: '2026-04-25T12:00:00.000Z',
    updatedAt: '2026-04-25T12:00:30.000Z',
    // Far-future expiry by default so the "Auto-deletes" indicator
    // renders quietly; tests that exercise the warning / danger tiers
    // override `expiresAt` explicitly.
    retentionDays: 30,
    expiresAt: '2026-05-25T12:00:00.000Z',
    ...overrides,
  };
}

function renderPage(id: string): ReturnType<typeof render> {
  routeParams = { id };
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <QueryClientProvider client={client}>
        <RecordingDetailPage params={Promise.resolve({ id })} />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  getRecordingMock.mockReset();
  getRecordingPlaybackUrlMock.mockReset();
  getRecordingThumbnailUrlMock.mockReset();
  getRecordingManifestUrlMock.mockReset();
  // Default thumbnail to null so the existing tests don't need to set it.
  getRecordingThumbnailUrlMock.mockResolvedValue(null);
  pushMock.mockReset();
  hlsCtorCalls.length = 0;
  authState = {
    activeOrgId: 'org-1',
    organizations: [makeOrg(OrgRole.OWNER)],
  };
});

afterEach(() => {
  cleanup();
});

describe('RecordingDetailPage', () => {
  it('renders the <video> element with the presigned playback URL when ready', async () => {
    getRecordingMock.mockResolvedValueOnce(
      makeRecording({ id: 'r-1', status: 'ready' }),
    );
    getRecordingPlaybackUrlMock.mockResolvedValueOnce({
      url: 'https://s3.signed/x.webm',
      expiresAt: '2026-04-25T13:00:00.000Z',
    });

    const { findByTestId, queryByTestId } = renderPage('r-1');

    const video = (await findByTestId(
      'recording-detail-video',
    )) as HTMLVideoElement;
    expect(video.tagName).toBe('VIDEO');
    // mountHlsSource is async; the raw src is set on the next microtask.
    await waitFor(() => {
      expect(video.getAttribute('src')).toBe('https://s3.signed/x.webm');
    });
    // The `data-source-kind` attribute reflects the resolution chain
    // — `raw` when no HLS manifest is available, which is the default
    // for a recording whose transcode hasn't completed.
    expect(video.getAttribute('data-source-kind')).toBe('raw');
    expect(queryByTestId('recording-not-ready')).toBeNull();
    // No manifest fetch should happen for a row whose transcodeStatus
    // is not 'succeeded'.
    expect(getRecordingManifestUrlMock).not.toHaveBeenCalled();
  });

  it('renders an urgent "Auto-deletes" banner when expiry is imminent', async () => {
    const soon = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    getRecordingMock.mockResolvedValueOnce(
      makeRecording({ id: 'r-1', status: 'ready', expiresAt: soon }),
    );
    getRecordingPlaybackUrlMock.mockResolvedValueOnce({
      url: 'https://s3.signed/x.webm',
      expiresAt: '2026-04-25T13:00:00.000Z',
    });

    const { findByTestId } = renderPage('r-1');
    const banner = await findByTestId('recording-detail-expiry');
    expect(banner.getAttribute('data-tone')).toBe('danger');
  });

  it('renders the "Recording is pending" banner when not ready', async () => {
    getRecordingMock.mockResolvedValueOnce(
      makeRecording({ id: 'r-1', status: 'pending' }),
    );

    const { findByTestId, queryByTestId } = renderPage('r-1');

    const banner = await findByTestId('recording-not-ready');
    expect(banner.textContent).toContain('Recording is pending');
    expect(queryByTestId('recording-detail-video')).toBeNull();
    // Playback URL must not have been requested for non-ready rows.
    expect(getRecordingPlaybackUrlMock).not.toHaveBeenCalled();
  });

  /**
   * Session 8.1 Track A — HLS transcode succeeded path.
   *
   * When the row reports `transcodeStatus === 'succeeded'`, the page
   * MUST:
   *   1. fetch the manifest URL via `getRecordingManifestUrl(id)`,
   *   2. mount hls.js with the returned URL (jsdom never reports
   *      Safari-native HLS support, so the dynamic-import branch is
   *      always taken in this environment),
   *   3. expose `data-source-kind="hls"` + `data-source-url=<manifest>`
   *      on the `<video>` so the test (and any future debugging hook)
   *      can observe the resolution chain without poking into hls.js
   *      internals.
   */
  it('uses the HLS manifest URL when transcodeStatus is succeeded', async () => {
    getRecordingMock.mockResolvedValueOnce(
      makeRecording({
        id: 'r-1',
        status: 'ready',
        transcodeStatus: 'succeeded',
        hlsManifestKey: 'recordings/org-1/r-1/hls/master.m3u8',
      }),
    );
    getRecordingPlaybackUrlMock.mockResolvedValueOnce({
      url: 'https://s3.signed/x.webm',
      expiresAt: '2026-04-25T13:00:00.000Z',
    });
    getRecordingManifestUrlMock.mockResolvedValueOnce(
      'https://s3.signed/master.m3u8?token=abc',
    );

    const { findByTestId } = renderPage('r-1');

    const video = (await findByTestId(
      'recording-detail-video',
    )) as HTMLVideoElement;

    await waitFor(() => {
      expect(video.getAttribute('data-source-kind')).toBe('hls');
    });
    expect(getRecordingManifestUrlMock).toHaveBeenCalledWith('r-1');
    expect(video.getAttribute('data-source-url')).toBe(
      'https://s3.signed/master.m3u8?token=abc',
    );

    // hls.js must have been instantiated, the manifest loaded, and
    // the media element attached. The dynamic import resolves on the
    // next microtask after the effect runs.
    await waitFor(() => {
      expect(hlsCtorCalls).toHaveLength(1);
    });
    const firstHlsCall = hlsCtorCalls[0];
    if (!firstHlsCall) throw new Error('expected one hls.js construction');
    expect(firstHlsCall.loadedSource).toBe(
      'https://s3.signed/master.m3u8?token=abc',
    );
    expect(firstHlsCall.attachedTo).toBe(video);
  });
});
