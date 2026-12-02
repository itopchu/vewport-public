/**
 * Session 7.4 Track B — Recordings list page tests.
 *
 * Covers: row rendering, role-gated Delete button, pagination wiring,
 * and the empty state. Mocks the recordings-api wrapper so the test
 * never hits the network, and stubs the auth-store selector so we can
 * vary the active org's role per test.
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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '../../../../../messages/en.json';
import {
  OrgRole,
  type AuthOrganization,
  type PaginatedResult,
  type PreviewRecording,
} from '@vewport/shared-types';

// ---------------------------------------------------------------------------
// Mocks. Important: vi.mock factories must not reference outer variables
// before they're hoisted. We declare the spies here, register them in
// `vi.mock` factories that close over `import.meta`-safe identifiers, and
// then read them back via `vi.mocked` in each test.
// ---------------------------------------------------------------------------

vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

// The New-recording picker (rendered by the page) calls useRouter at mount.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

// The picker's screen arm lists screens; the page never opens it in these
// tests, but the module is imported, so stub the wrappers it pulls in.
vi.mock('@/lib/screens-api', () => ({
  listScreensPage: vi.fn().mockResolvedValue({
    data: [],
    meta: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
  }),
  recordScreen: vi.fn(),
  SCREENS_PAGE_SIZE: 100,
}));

vi.mock('@/lib/recordings-api', () => ({
  listRecordings: vi.fn(),
  deleteRecording: vi.fn(),
  getRecording: vi.fn(),
  getRecordingPlaybackUrl: vi.fn(),
  getRecordingThumbnailUrl: vi.fn(),
}));

// next/link works in jsdom out of the box, but we strip the prefetcher.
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

import RecordingsPage from '../page';
import * as recordingsApi from '@/lib/recordings-api';

const listRecordingsMock = recordingsApi.listRecordings as unknown as Mock;
const deleteRecordingMock = recordingsApi.deleteRecording as unknown as Mock;
const getRecordingThumbnailUrlMock =
  recordingsApi.getRecordingThumbnailUrl as unknown as Mock;
const getRecordingPlaybackUrlMock =
  recordingsApi.getRecordingPlaybackUrl as unknown as Mock;

function makeOrg(role: OrgRole): AuthOrganization {
  return {
    id: 'org-1',
    name: 'Acme',
    slug: 'acme',
    plan: 'professional',
    role,
  } as unknown as AuthOrganization;
}

function makeRecording(overrides: Partial<PreviewRecording>): PreviewRecording {
  return {
    id: 'r-1',
    organizationId: 'org-1',
    designerUserId: 'user-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    name: 'Recording 1',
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
    // Far-future expiry by default so the "Auto-deletes" chip renders
    // in its quiet neutral tone; tests that exercise the warning /
    // danger tiers override `expiresAt` explicitly.
    retentionDays: 30,
    expiresAt: '2026-05-25T12:00:00.000Z',
    ...overrides,
  };
}

function makeListPage(
  data: PreviewRecording[],
  meta?: Partial<PaginatedResult<PreviewRecording>['meta']>,
): PaginatedResult<PreviewRecording> {
  return {
    data,
    meta: {
      page: 1,
      pageSize: 20,
      total: data.length,
      totalPages: Math.max(1, Math.ceil(data.length / 20)),
      ...meta,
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
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <QueryClientProvider client={client}>
        <RecordingsPage />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  listRecordingsMock.mockReset();
  deleteRecordingMock.mockReset();
  getRecordingThumbnailUrlMock.mockReset();
  getRecordingThumbnailUrlMock.mockResolvedValue(null);
  getRecordingPlaybackUrlMock.mockReset();
  authState = {
    activeOrgId: 'org-1',
    organizations: [makeOrg(OrgRole.OWNER)],
  };
});

afterEach(() => {
  cleanup();
});

describe('RecordingsPage', () => {
  it('renders one row per recording', async () => {
    const recordings = [
      makeRecording({ id: 'r-1', name: 'Spring promo' }),
      makeRecording({ id: 'r-2', name: 'Holiday teaser' }),
      makeRecording({ id: 'r-3', name: 'Welcome' }),
    ];
    listRecordingsMock.mockResolvedValueOnce(makeListPage(recordings));

    const { findByTestId, queryByTestId } = renderPage();

    await findByTestId('recording-name-r-1');
    expect(queryByTestId('recording-name-r-2')).not.toBeNull();
    expect(queryByTestId('recording-name-r-3')).not.toBeNull();
    expect(queryByTestId('recordings-empty')).toBeNull();
  });

  it('hides Delete buttons for VIEWER and shows them for ADMIN', async () => {
    const recordings = [makeRecording({ id: 'r-1' })];

    // First render: VIEWER role.
    authState = {
      activeOrgId: 'org-1',
      organizations: [makeOrg(OrgRole.VIEWER)],
    };
    listRecordingsMock.mockResolvedValueOnce(makeListPage(recordings));

    const viewerRender = renderPage();
    await viewerRender.findByTestId('recording-name-r-1');
    expect(viewerRender.queryByTestId('recording-delete-r-1')).toBeNull();
    viewerRender.unmount();

    // Second render: ADMIN role — delete button should be visible.
    authState = {
      activeOrgId: 'org-1',
      organizations: [makeOrg(OrgRole.ADMIN)],
    };
    listRecordingsMock.mockResolvedValueOnce(makeListPage(recordings));

    const adminRender = renderPage();
    await adminRender.findByTestId('recording-name-r-1');
    expect(adminRender.queryByTestId('recording-delete-r-1')).not.toBeNull();
  });

  it('paginates next: clicking Next refetches with page=2', async () => {
    // First page: 20 items, totalPages = 2 so the Next button is enabled.
    const firstPage = makeListPage(
      Array.from({ length: 20 }, (_, i) =>
        makeRecording({ id: 'r-' + i, name: 'Recording ' + i }),
      ),
      { total: 25, totalPages: 2 },
    );
    const secondPage = makeListPage(
      [makeRecording({ id: 'r-99', name: 'Last one' })],
      { page: 2, total: 25, totalPages: 2 },
    );

    listRecordingsMock
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);

    const { findByTestId } = renderPage();
    const nextBtn = (await findByTestId(
      'recordings-pagination-next',
    )) as HTMLButtonElement;

    await waitFor(() => {
      expect(nextBtn.disabled).toBe(false);
    });

    await act(async () => {
      fireEvent.click(nextBtn);
    });

    await waitFor(() => {
      expect(listRecordingsMock).toHaveBeenCalledTimes(2);
    });
    const secondCall = listRecordingsMock.mock.calls[1]?.[0];
    expect(secondCall).toEqual({ page: 2, pageSize: 20 });
  });

  it('renders the empty state when there are no recordings', async () => {
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([], { total: 0, totalPages: 1 }),
    );

    const { findByTestId, queryByTestId } = renderPage();
    await findByTestId('recordings-empty');
    expect(queryByTestId('recordings-table')).toBeNull();
  });

  it('empty-state CTA opens the New-recording picker (not a /screens link)', async () => {
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([], { total: 0, totalPages: 1 }),
    );

    const { findByTestId, queryByTestId } = renderPage();
    const cta = (await findByTestId(
      'recordings-empty-record-screen',
    )) as HTMLElement;
    // It is a button, not an anchor to /screens.
    expect(cta.getAttribute('href')).toBeNull();

    await act(async () => {
      fireEvent.click(cta);
    });

    await findByTestId('new-recording-dialog');
    // Still on the choose step: the screen picker hasn't been requested.
    expect(queryByTestId('new-recording-screen-select')).toBeNull();
  });

  it('header exposes a New-recording action even when rows exist', async () => {
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([makeRecording({ id: 'r-1' })]),
    );
    const { findByTestId } = renderPage();
    await findByTestId('recordings-new-button');
  });

  it('shows a danger-tone "Auto-deletes" indicator when expiry is imminent', async () => {
    // Expires in ~12h → past the ≤2-day urgency threshold → danger tone.
    const soon = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([
        makeRecording({ id: 'r-1', name: 'Expiring soon', expiresAt: soon }),
      ]),
    );

    const { findByTestId } = renderPage();
    const chip = await findByTestId('recording-expiry-r-1');
    expect(chip.getAttribute('data-tone')).toBe('danger');
  });

  it('keeps the "Auto-deletes" indicator quiet when expiry is far away', async () => {
    const far = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([
        makeRecording({ id: 'r-1', name: 'Plenty of time', expiresAt: far }),
      ]),
    );

    const { findByTestId } = renderPage();
    const chip = await findByTestId('recording-expiry-r-1');
    expect(chip.getAttribute('data-tone')).toBe('neutral');
  });

  it('list-row Download fetches the presigned URL on click', async () => {
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([makeRecording({ id: 'r-1', status: 'ready' })]),
    );
    getRecordingPlaybackUrlMock.mockResolvedValueOnce({
      url: 'https://s3.signed/r-1.webm',
      expiresAt: '2026-04-25T13:00:00.000Z',
    });

    const { findByTestId } = renderPage();
    const downloadBtn = (await findByTestId(
      'recording-download-r-1',
    )) as HTMLButtonElement;

    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    await waitFor(() => {
      expect(getRecordingPlaybackUrlMock).toHaveBeenCalledWith('r-1');
    });
  });

  it('hides the list-row Download button for a non-ready recording', async () => {
    listRecordingsMock.mockResolvedValueOnce(
      makeListPage([makeRecording({ id: 'r-1', status: 'pending' })]),
    );

    const { findByTestId, queryByTestId } = renderPage();
    await findByTestId('recording-name-r-1');
    expect(queryByTestId('recording-download-r-1')).toBeNull();
  });
});
