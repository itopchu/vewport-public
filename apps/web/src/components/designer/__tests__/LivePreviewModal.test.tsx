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
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import {
  OrgRole,
  ScreenStatus,
  ScreenOrientation,
  type Screen,
} from '@vewport/shared-types';
import type { LivePreviewState } from '@/lib/live-preview-client';
import enMessages from '../../../../messages/en.json';

/**
 * The modal now consumes `useTranslations('designer.livePreview')`, so every
 * render must sit under the en-locale i18n provider. The English catalog
 * resolves to the same literal strings the assertions below check.
 */
function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// ---------------------------------------------------------------------------
// Module mocks. Per Track A spec: mock LivePreviewClient (the modal never
// touches RTCPeerConnection itself, only the client) and the socket
// acquisition. The screens "query" is a Zustand selector hook in this app —
// mock the selector module wholesale so we control the returned list.
// ---------------------------------------------------------------------------

vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

// Session 7.4 Track A — recordings api wrappers. The modal awaits
// capture before calling `createPendingRecording` with exact size; the
// recorder calls `uploadRecordingBlob` on stop. Tests drive both
// surfaces via `mockImplementation`.
vi.mock('@/lib/recordings-api', () => ({
  createPendingRecording: vi.fn(),
  finalizeRecording: vi.fn(),
  failRecording: vi.fn(),
  uploadRecordingBlob: vi.fn(),
  listRecordings: vi.fn(),
  getRecording: vi.fn(),
  getRecordingPlaybackUrl: vi.fn(),
  deleteRecording: vi.fn(),
}));

vi.mock('@/lib/screens-api', () => ({
  listScreens: vi.fn(async () => MOCK_SCREENS),
}));

const setScreensMock = vi.fn();
const useScreensListMock = vi.fn<(...args: []) => Screen[]>();
const useScreensStoreMock = vi.fn<(...args: [(state: unknown) => unknown]) => unknown>();

vi.mock('@/stores/screensStore', () => ({
  useScreensList: (): Screen[] => useScreensListMock(),
  useScreensStore: (selector: (state: unknown) => unknown): unknown =>
    useScreensStoreMock(selector),
}));

const useAuthStoreMock = vi.fn<(...args: [(state: unknown) => unknown]) => unknown>();
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign((selector: (state: unknown) => unknown): unknown => useAuthStoreMock(selector), { getState: () => FAKE_AUTH_STATE }),
}));

interface FakeClient {
  start: Mock;
  stop: Mock;
  getState: Mock;
  getTargetScreenIds: Mock;
  getPerScreenState: Mock;
  onStateChange: Mock;
}

const fakeClient: FakeClient = {
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
  getState: vi.fn((): LivePreviewState => 'idle'),
  getTargetScreenIds: vi.fn((): ReadonlyArray<string> => []),
  getPerScreenState: vi.fn(
    (): ReadonlyMap<string, LivePreviewState> => new Map(),
  ),
  onStateChange: vi.fn((_cb: (s: LivePreviewState) => void): (() => void) => {
    return (): void => undefined;
  }),
};

const livePreviewClientCtor = vi.fn(() => fakeClient);

vi.mock('@/lib/live-preview-client', () => ({
  LivePreviewClient: vi.fn().mockImplementation(() => fakeClient),
}));

vi.mock('@/lib/dashboard-socket', () => ({
  acquireDashboardSocket: vi.fn(() => ({
    socket: { on: vi.fn(), off: vi.fn(), emit: vi.fn() },
    release: vi.fn(),
  })),
  peekDashboardSocket: vi.fn(() => null),
}));

// useLivePreview is the hook the modal consumes. Mock it as a controllable
// surface so tests can drive `state` directly.
interface LivePreviewServerErrorShape {
  code: string;
  message: string;
  busyDesigner?: { userId: string; name: string };
}

interface LivePreviewHookState {
  state: LivePreviewState;
  perScreenState: ReadonlyMap<string, LivePreviewState>;
  targetScreenIds: ReadonlyArray<string>;
  start: Mock;
  stop: Mock;
  sendCursor: Mock;
  sendSelection: Mock;
  getCapturedStream: Mock;
  lastError: LivePreviewServerErrorShape | null;
  clearLastError: Mock;
}

const livePreviewHookState: LivePreviewHookState = {
  state: 'idle',
  perScreenState: new Map(),
  targetScreenIds: [],
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
  sendCursor: vi.fn(),
  sendSelection: vi.fn(),
  getCapturedStream: vi.fn(() => null),
  lastError: null,
  clearLastError: vi.fn(),
};

vi.mock('@/hooks/useLivePreview', () => ({
  useLivePreview: () => livePreviewHookState,
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ONLINE_SCREEN: Screen = {
  id: 'screen-online',
  organizationId: 'org-1',
  name: 'Lobby Display',
  slug: 'lobby-display',
  orientation: ScreenOrientation.LANDSCAPE,
  resolutionW: 1920,
  resolutionH: 1080,
  status: ScreenStatus.ONLINE,
  enabled: true,
  isSample: false,
  lastSeenAt: '2026-04-25T12:00:00.000Z',
  lastIp: '10.0.0.1',
  userAgent: null,
  currentGroupId: null,
  currentPlaylistId: null,
  emergencyOverrideUrl: null,
  metadata: {},
  createdAt: '2026-04-25T00:00:00.000Z',
  updatedAt: '2026-04-25T00:00:00.000Z',
};

const ONLINE_SCREEN_2: Screen = {
  ...ONLINE_SCREEN,
  id: 'screen-online-2',
  name: 'Hallway Display',
  slug: 'hallway-display',
};

const ONLINE_SCREEN_3: Screen = {
  ...ONLINE_SCREEN,
  id: 'screen-online-3',
  name: 'Reception Display',
  slug: 'reception-display',
};

const OFFLINE_SCREEN: Screen = {
  ...ONLINE_SCREEN,
  id: 'screen-offline',
  name: 'Cafeteria TV',
  slug: 'cafeteria-tv',
  status: ScreenStatus.OFFLINE,
  lastSeenAt: null,
  lastIp: null,
};

const MOCK_SCREENS: Screen[] = [ONLINE_SCREEN, OFFLINE_SCREEN];
const MOCK_SCREENS_MULTI: Screen[] = [
  ONLINE_SCREEN,
  ONLINE_SCREEN_2,
  ONLINE_SCREEN_3,
  OFFLINE_SCREEN,
];

const FAKE_AUTH_STATE = {
  user: { id: 'user-1' },
  accessToken: 'token-1',
  activeOrgId: 'org-1',
  organizations: [
    {
      id: 'org-1',
      slug: 'acme',
      name: 'Acme',
      plan: 'free',
      role: OrgRole.OWNER,
    },
  ],
};

// Now that all mocks are wired, import the SUT.
import { LivePreviewModal } from '../LivePreviewModal';

function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'captureStream', {
    configurable: true,
    value: () => new MediaStream(),
  });
  return canvas;
}

beforeEach(() => {
  livePreviewClientCtor.mockClear();
  fakeClient.start.mockClear();
  fakeClient.stop.mockClear();
  fakeClient.onStateChange.mockClear();
  fakeClient.onStateChange.mockReturnValue(() => undefined);

  livePreviewHookState.state = 'idle';
  livePreviewHookState.perScreenState = new Map();
  livePreviewHookState.targetScreenIds = [];
  livePreviewHookState.start.mockReset();
  livePreviewHookState.start.mockImplementation(async () => undefined);
  livePreviewHookState.stop.mockReset();
  livePreviewHookState.stop.mockImplementation(async () => undefined);
  livePreviewHookState.sendCursor.mockReset();
  livePreviewHookState.sendSelection.mockReset();
  livePreviewHookState.getCapturedStream.mockReset();
  livePreviewHookState.getCapturedStream.mockReturnValue(null);
  livePreviewHookState.lastError = null;
  livePreviewHookState.clearLastError.mockReset();

  useScreensListMock.mockReturnValue(MOCK_SCREENS);
  useScreensStoreMock.mockImplementation((selector: (state: unknown) => unknown) =>
    selector({ setScreens: setScreensMock }),
  );
  FAKE_AUTH_STATE.activeOrgId = 'org-1';
  FAKE_AUTH_STATE.user.id = 'user-1';
  useAuthStoreMock.mockImplementation((selector: (state: unknown) => unknown) =>
    selector(FAKE_AUTH_STATE),
  );

  // jsdom doesn't ship MediaStream — provide a minimal stub.
  if (typeof (globalThis as { MediaStream?: unknown }).MediaStream === 'undefined') {
    (globalThis as { MediaStream: unknown }).MediaStream = class {
      getTracks(): unknown[] {
        return [];
      }
    };
  }
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LivePreviewModal', () => {
  it('renders the screens list with status pills', () => {
    const { getByTestId, getAllByText } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    expect(getByTestId('live-preview-modal')).toBeDefined();
    expect(getByTestId('live-preview-screen-screen-online')).toBeDefined();
    expect(getByTestId('live-preview-screen-screen-offline')).toBeDefined();
    expect(getAllByText('Online').length).toBeGreaterThan(0);
    expect(getAllByText('Offline').length).toBeGreaterThan(0);
  });

  it('checking an online screen and clicking Send calls start([id], canvas)', async () => {
    const canvas = makeCanvas();
    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => canvas}
      />,
    );

    const checkbox = getByTestId(
      'live-preview-screen-screen-online-checkbox',
    ) as HTMLInputElement;
    await act(async () => {
      fireEvent.click(checkbox);
    });
    expect(checkbox.checked).toBe(true);

    const sendButton = getByTestId('live-preview-send') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(sendButton);
    });

    await waitFor(() => {
      expect(livePreviewHookState.start).toHaveBeenCalledTimes(1);
    });
    expect(livePreviewHookState.start).toHaveBeenCalledWith(
      ['screen-online'],
      canvas,
    );
  });

  it('an offline screen has a disabled checkbox; Send stays disabled', async () => {
    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const offlineCheckbox = getByTestId(
      'live-preview-screen-screen-offline-checkbox',
    ) as HTMLInputElement;
    expect(offlineCheckbox.disabled).toBe(true);

    await act(async () => {
      fireEvent.click(offlineCheckbox);
    });

    expect(offlineCheckbox.checked).toBe(false);
    const sendButton = getByTestId('live-preview-send') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    expect(livePreviewHookState.start).not.toHaveBeenCalled();
  });

  it('Stop button calls hook.stop()', async () => {
    livePreviewHookState.state = 'live';
    livePreviewHookState.targetScreenIds = ['screen-online'];
    livePreviewHookState.perScreenState = new Map<string, LivePreviewState>([
      ['screen-online', 'live'],
    ]);

    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const stopButton = getByTestId('live-preview-stop');
    await act(async () => {
      fireEvent.click(stopButton);
    });

    await waitFor(() => {
      expect(livePreviewHookState.stop).toHaveBeenCalledTimes(1);
    });
  });

  it('renders the error banner when state is "error"', () => {
    livePreviewHookState.state = 'error';
    livePreviewHookState.targetScreenIds = [];
    livePreviewHookState.perScreenState = new Map<string, LivePreviewState>([
      ['screen-online', 'error'],
    ]);

    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const banner = getByTestId('live-preview-banner');
    expect(banner.textContent ?? '').toContain('Error');
  });
});

// ---------------------------------------------------------------------------
// Session 7.1 Track A — multi-screen broadcast
// ---------------------------------------------------------------------------

describe('LivePreviewModal — multi-screen (Session 7.1 Track A)', () => {
  beforeEach(() => {
    useScreensListMock.mockReturnValue(MOCK_SCREENS_MULTI);
  });

  it('multi-select checkboxes toggle and update the Send label', async () => {
    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const a = getByTestId(
      'live-preview-screen-screen-online-checkbox',
    ) as HTMLInputElement;
    const b = getByTestId(
      'live-preview-screen-screen-online-2-checkbox',
    ) as HTMLInputElement;

    await act(async () => {
      fireEvent.click(a);
    });
    await act(async () => {
      fireEvent.click(b);
    });

    expect(a.checked).toBe(true);
    expect(b.checked).toBe(true);

    const sendButton = getByTestId('live-preview-send');
    expect(sendButton.textContent ?? '').toContain('Send to 2 screens');
  });

  it('Send fans out to N screens in a single start() call', async () => {
    const canvas = makeCanvas();
    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => canvas}
      />,
    );

    const a = getByTestId(
      'live-preview-screen-screen-online-checkbox',
    ) as HTMLInputElement;
    const b = getByTestId(
      'live-preview-screen-screen-online-2-checkbox',
    ) as HTMLInputElement;
    const c = getByTestId(
      'live-preview-screen-screen-online-3-checkbox',
    ) as HTMLInputElement;

    await act(async () => {
      fireEvent.click(a);
      fireEvent.click(b);
      fireEvent.click(c);
    });

    const sendButton = getByTestId('live-preview-send') as HTMLButtonElement;
    expect(sendButton.textContent ?? '').toContain('Send to 3 screens');

    await act(async () => {
      fireEvent.click(sendButton);
    });

    await waitFor(() => {
      expect(livePreviewHookState.start).toHaveBeenCalledTimes(1);
    });
    const callArgs = livePreviewHookState.start.mock.calls[0];
    expect(callArgs).toBeDefined();
    const ids = callArgs?.[0];
    expect(Array.isArray(ids)).toBe(true);
    expect((ids as ReadonlyArray<string>).slice().sort()).toEqual([
      'screen-online',
      'screen-online-2',
      'screen-online-3',
    ]);
    expect(callArgs?.[1]).toBe(canvas);
  });

  it('per-screen status indicators reflect the perScreenState map', () => {
    livePreviewHookState.state = 'live';
    livePreviewHookState.targetScreenIds = [
      'screen-online',
      'screen-online-2',
      'screen-online-3',
    ];
    livePreviewHookState.perScreenState = new Map<string, LivePreviewState>([
      ['screen-online', 'live'],
      ['screen-online-2', 'connecting'],
      ['screen-online-3', 'error'],
    ]);

    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    expect(
      getByTestId('live-preview-screen-screen-online-status').getAttribute(
        'data-state',
      ),
    ).toBe('live');
    expect(
      getByTestId(
        'live-preview-screen-screen-online-2-status',
      ).getAttribute('data-state'),
    ).toBe('connecting');
    expect(
      getByTestId(
        'live-preview-screen-screen-online-3-status',
      ).getAttribute('data-state'),
    ).toBe('error');
  });

  it('deselecting all checked rows disables the Send button', async () => {
    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const a = getByTestId(
      'live-preview-screen-screen-online-checkbox',
    ) as HTMLInputElement;

    // Initially nothing checked → Send disabled.
    let sendButton = getByTestId('live-preview-send') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);

    // Check, then uncheck.
    await act(async () => {
      fireEvent.click(a);
    });
    sendButton = getByTestId('live-preview-send') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(a);
    });

    sendButton = getByTestId('live-preview-send') as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
  });

  it('PREVIEW_BUSY error with busyDesigner shows "Already live by: <name>"', () => {
    // Session 7.2 Track C — when the api rejects an offer because
    // another designer holds the screen, the modal must surface that
    // designer's name verbatim instead of the generic "screen busy"
    // hint.
    livePreviewHookState.state = 'idle';
    livePreviewHookState.targetScreenIds = [];
    livePreviewHookState.perScreenState = new Map();
    livePreviewHookState.lastError = {
      code: 'PREVIEW_BUSY',
      message: 'screen is busy',
      busyDesigner: { userId: 'user-99', name: 'Carla Collaborator' },
    };

    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const banner = getByTestId('live-preview-banner');
    expect(banner.textContent ?? '').toContain(
      'Already live by: Carla Collaborator',
    );
  });

  it('partial-live state shows a banner with live + error counts', () => {
    livePreviewHookState.state = 'live';
    livePreviewHookState.targetScreenIds = [
      'screen-online',
      'screen-online-2',
      'screen-online-3',
    ];
    livePreviewHookState.perScreenState = new Map<string, LivePreviewState>([
      ['screen-online', 'live'],
      ['screen-online-2', 'live'],
      ['screen-online-3', 'error'],
    ]);

    const { getByTestId } = renderWithIntl(
      <LivePreviewModal
        open
        onOpenChange={() => undefined}
        getCanvas={() => makeCanvas()}
      />,
    );

    const banner = getByTestId('live-preview-banner');
    const text = banner.textContent ?? '';
    expect(text).toContain('Live on 2 screens');
    expect(text).toContain('1 error');
  });
});

// ---------------------------------------------------------------------------
// Session 7.4 Track A — upload-on-stop integration.
//
// On Record click the modal POSTs `/v1/preview-recordings` to mint a
// pending row + presigned PUT URL, then constructs the recorder with
// `uploadTo` wired to that URL. As the PUT progresses the recorder
// fires `onUploadProgress`, which the modal mirrors into the inline
// `live-preview-upload-progress` block. This test drives the full
// happy path through to the progress UI.
// ---------------------------------------------------------------------------

describe('LivePreviewModal — upload-on-stop (Session 7.4 Track A)', () => {
  it.each(['upload', 'refused', 'switched-before-stop', 'switched-during-authorization'] as const)('authorizes after capture and handles %s', async (mode) => {
    // The Record button only renders when `state === 'live'` or the
    // recorder itself is non-idle, per the existing 7.2 footer logic.
    livePreviewHookState.state = 'live';
    livePreviewHookState.targetScreenIds = ['screen-online'];
    livePreviewHookState.perScreenState = new Map<string, LivePreviewState>([
      ['screen-online', 'live'],
    ]);

    // Provide a `MediaStream` for the recorder to attach to; the
    // jsdom stub installed in `beforeEach` is enough.
    const fakeStream = new (
      globalThis as { MediaStream: new () => MediaStream }
    ).MediaStream();
    livePreviewHookState.getCapturedStream.mockReturnValue(fakeStream);

    // Install a minimal `MediaRecorder` mock so `PreviewRecorder.start`
    // succeeds. The recorder lives outside the modal but is fully
    // exercised by it once Record is clicked.
    class MockMediaRecorder {
      static isTypeSupported(_mime: string): boolean {
        return true;
      }
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      state: 'inactive' | 'recording' = 'inactive';
      constructor(
        _stream: MediaStream,
        _opts?: { mimeType?: string },
      ) {
        // Constructor only — the recorder lifecycle is driven by
        // start() / stop() below.
      }
      start(_timeslice?: number): void {
        this.state = 'recording';
      }
      stop(): void {
        this.state = 'inactive';
        // Defer onstop to a microtask so the modal observes the
        // pre-stop state synchronously, matching real browsers.
        queueMicrotask(() => {
          this.ondataavailable?.({
            data: new Blob(['recorded'], { type: 'video/webm' }),
          });
          this.onstop?.();
        });
      }
    }
    const previousRecorder = (
      globalThis as { MediaRecorder?: unknown }
    ).MediaRecorder;
    (globalThis as { MediaRecorder: unknown }).MediaRecorder =
      MockMediaRecorder;

    // Wire the recordings-api mocks. `createPendingRecording`
    // resolves immediately; `uploadRecordingBlob` invokes the
    // progress callback once before resolving so the modal mirrors
    // the partial progress into state. `finalizeRecording` resolves
    // so the success toast path doesn't throw.
    const recordingsApi = (await import('@/lib/recordings-api')) as unknown as {
      createPendingRecording: Mock;
      finalizeRecording: Mock;
      failRecording: Mock;
      uploadRecordingBlob: Mock;
    };
    recordingsApi.createPendingRecording.mockReset();
    recordingsApi.finalizeRecording.mockReset();
    recordingsApi.failRecording.mockReset();
    recordingsApi.uploadRecordingBlob.mockReset();

    recordingsApi.createPendingRecording.mockResolvedValue({
      id: 'r-1',
      presignedUploadUrl: 'https://s3.example.test/recordings/r-1.webm?sig=x',
      storageKey: 'recordings/org-1/r-1.webm',
    });
    if (mode === 'refused') recordingsApi.createPendingRecording.mockRejectedValue(new Error('storage quota'));
    if (mode === 'switched-during-authorization') recordingsApi.createPendingRecording.mockImplementation(async () => { FAKE_AUTH_STATE.activeOrgId = 'org-2'; return { id: 'r-1', presignedUploadUrl: 'https://storage.invalid/owned', storageKey: 'owned' }; });
    recordingsApi.finalizeRecording.mockResolvedValue({});
    recordingsApi.failRecording.mockResolvedValue(undefined);

    const uploadController: { resolve: (() => void) | null } = {
      resolve: null,
    };
    recordingsApi.uploadRecordingBlob.mockImplementation(
      (
        _url: string,
        _blob: Blob,
        onProgress?: (loaded: number, total: number) => void,
      ): Promise<void> => {
        // Emit a single in-flight progress event before resolving so
        // the modal's `uploadProgress` state is non-null when the
        // assertion runs.
        if (onProgress) {
          onProgress(50, 100);
        }
        return new Promise<void>((resolve) => {
          uploadController.resolve = resolve;
        });
      },
    );

    let queryByTestId: (id: string) => HTMLElement | null;
    let getByTestId: (id: string) => HTMLElement;
    try {
      const result = renderWithIntl(
        <LivePreviewModal
          open
          onOpenChange={() => undefined}
          getCanvas={() => makeCanvas()}
        />,
      );
      queryByTestId = result.queryByTestId;
      getByTestId = result.getByTestId;

      // Click Record. Async because `handleStartRecording` awaits
      // `createPendingRecording`.
      await act(async () => {
        fireEvent.click(getByTestId('live-preview-record-start'));
      });

      // Drain microtasks so the recorder is constructed + started.
      await waitFor(() => {
        expect(getByTestId('live-preview-record-stop')).toBeDefined();
        expect(recordingsApi.createPendingRecording).not.toHaveBeenCalled();
      });

      if (mode === 'switched-before-stop') FAKE_AUTH_STATE.activeOrgId = 'org-2';

      // Click Stop — this triggers the recorder's onstop, which fires
      // the local `onStop` callback AND kicks off the upload via
      // `uploadRecordingBlob`. The progress callback runs before the
      // upload promise resolves, so React state is updated to a
      // non-null `uploadProgress`.
      await act(async () => {
        fireEvent.click(getByTestId('live-preview-record-stop'));
      });

      if (mode === 'switched-before-stop') {
        expect(recordingsApi.createPendingRecording).not.toHaveBeenCalled();
        expect(recordingsApi.uploadRecordingBlob).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => { expect(recordingsApi.createPendingRecording).toHaveBeenCalledTimes(1); });
      const requested = recordingsApi.createPendingRecording.mock.calls[0]?.[0] as { sizeBytes: number };
      expect(requested.sizeBytes).toBeGreaterThan(0);
      if (mode === 'refused' || mode === 'switched-during-authorization') {
        await waitFor(() => { expect(queryByTestId('live-preview-upload-progress')).toBeNull(); });
        expect(recordingsApi.uploadRecordingBlob).not.toHaveBeenCalled();
        expect(recordingsApi.finalizeRecording).not.toHaveBeenCalled();
        if (mode === 'refused') expect(recordingsApi.failRecording).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => { expect(recordingsApi.uploadRecordingBlob).toHaveBeenCalledTimes(1); });
      const uploaded = recordingsApi.uploadRecordingBlob.mock.calls[0]?.[1] as Blob;
      expect(requested.sizeBytes).toBe(uploaded.size);


      // The progress UI must be rendered while the PUT is mid-flight.
      await waitFor(() => {
        const progress = queryByTestId('live-preview-upload-progress');
        expect(progress).not.toBeNull();
      });

      const progress = getByTestId('live-preview-upload-progress');
      expect(progress.textContent ?? '').toContain('50%');
    } finally {
      // Resolve the dangling upload promise so the test cleanup
      // doesn't trip on an unsettled mock, then restore the global.
      const pending = uploadController.resolve;
      if (pending) pending();
      (globalThis as { MediaRecorder?: unknown }).MediaRecorder =
        previousRecorder;
      // Drain any trailing microtasks so finalize calls land before
      // the next test touches the same mocks.
      await act(async () => {
        for (let i = 0; i < 4; i += 1) {
          await Promise.resolve();
        }
      });
    }
  });
});
