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
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AlertContentKind,
  AlertScope,
  AlertSeverity,
  AlertSource,
  AlertStatus,
  ScreenOrientation,
  ScreenStatus,
  type AlertBroadcastSummary,
  type Screen,
} from '@vewport/shared-types';

/**
 * RTL coverage for the AlertComposerDialog targeting rework (ADR 171 — sample
 * screens are valid broadcast targets) plus the client-side ALL-scope
 * zero-screens guard.
 *
 * Mirrors the harness in `AddScreenModal.test.tsx`: every api-lib module the
 * dialog's hooks touch is replaced with a `vi.mock` factory BEFORE the
 * component import, plus an inline next-intl catalog + interpolator so the
 * dialog renders deterministic strings without booting the provider stack.
 * The real TanStack hooks (`useAllScreensQuery`, `useBroadcastAlertMutation`)
 * run against a per-test `QueryClient`, so `validate()`'s "query has LOADED"
 * condition is exercised for real — only the network layer is mocked.
 *
 * Covered behaviours:
 *   1. SCREENS scope — a sample screen appears in the picker WITH the shared
 *      SampleBadge (`data-testid="sample-badge"`); it is no longer filtered.
 *   2. ALL scope, loaded-and-empty org — submit is blocked client-side with
 *      `alerts.composer.scope.noScreensInWorkspace`; broadcast is NOT called.
 *   3. ALL scope, org with ONLY sample screens — submit broadcasts (samples
 *      count as reachable targets).
 */

vi.mock('@/lib/env', () => ({
  env: {
    playerUrl: 'http://localhost:3001',
    apiBaseUrl: 'http://localhost:4000/v1',
    appUrl: 'http://localhost:3000',
  },
}));

vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

// The dialog's data layer. `listAllScreens` feeds useAllScreensQuery (the
// real hook runs); `broadcastAlert` backs useBroadcastAlertMutation. The
// extra screens-api exports exist because `@/hooks/useScreens` destructures
// them at import time.
vi.mock('@/lib/screens-api', () => ({
  getScreen: vi.fn(),
  getScreenStats: vi.fn(),
  listAllScreens: vi.fn(),
  listScreensPage: vi.fn(),
  SCREENS_PAGE_SIZE: 50,
}));
vi.mock('@/lib/alerts-api', () => ({
  broadcastAlert: vi.fn(),
  clearAlert: vi.fn(),
  clearAllAlerts: vi.fn(),
  getActiveAlerts: vi.fn(),
}));
vi.mock('@/lib/screen-groups-api', () => ({
  listGroups: vi.fn(() => Promise.resolve([])),
}));
vi.mock('@/lib/templates-api', () => ({
  listTemplates: vi.fn(() => Promise.resolve({ data: [] })),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (
    selector: (state: { activeOrgId: string | null }) => unknown,
  ) => selector({ activeOrgId: 'org-uuid-1' }),
}));
// useAllScreensQuery folds results into the screens store via
// `useScreensStore.getState().upsertScreens` — stub the store surface.
vi.mock('@/stores/screensStore', () => {
  const state = { upsertScreens: vi.fn(), upsertScreen: vi.fn() };
  const useScreensStore = Object.assign(
    (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
    { getState: () => state },
  );
  return { useScreensStore };
});

const CATALOG: Record<string, string> = {
  'alerts.composer.title': 'Broadcast emergency alert',
  'alerts.composer.description': 'Take over your screens with an alert.',
  'alerts.composer.scope.label': 'Send to',
  'alerts.composer.scope.all': 'All screens',
  'alerts.composer.scope.groups': 'Screen groups',
  'alerts.composer.scope.screens': 'Specific screens',
  'alerts.composer.scope.allHint': 'Every screen in this workspace.',
  'alerts.composer.scope.noGroups': 'No screen groups yet.',
  'alerts.composer.scope.noScreens': 'No screens yet.',
  'alerts.composer.scope.noScreensInWorkspace':
    'No screens in this workspace yet. Add or pair a screen first.',
  'alerts.composer.scope.selected': '{count} selected',
  'alerts.composer.scope.groupScreens': '{count} screens',
  'alerts.composer.content.label': 'Alert content',
  'alerts.composer.content.message': 'Message',
  'alerts.composer.content.template': 'Template',
  'alerts.composer.content.url': 'External URL',
  'alerts.composer.content.media': 'Media (video)',
  'alerts.composer.content.titlePlaceholder': 'Headline (optional)',
  'alerts.composer.content.messagePlaceholder': 'Alert message',
  'alerts.composer.content.templatePlaceholder': 'Choose an alert layout',
  'alerts.composer.content.urlPlaceholder': 'https://…',
  'alerts.composer.content.mediaUrlPlaceholder': 'https://… (media)',
  'alerts.composer.content.severity': 'Severity',
  'alerts.composer.content.severityInfo': 'Info',
  'alerts.composer.content.severityWarning': 'Warning',
  'alerts.composer.content.severityCritical': 'Critical',
  'alerts.composer.content.withSound': 'Play with sound',
  'alerts.composer.content.mediaHint': 'Plays full-screen.',
  'alerts.composer.duration.label': 'Duration',
  'alerts.composer.duration.minutes': '{count} min',
  'alerts.composer.duration.autoRestore': 'Auto-restore',
  'alerts.composer.duration.autoRestoreOnHint': 'Restores automatically.',
  'alerts.composer.duration.autoRestoreOffHint': 'Stays until cleared.',
  'alerts.composer.submit': 'Broadcast now',
  'alerts.composer.submitting': 'Broadcasting…',
  'alerts.composer.cancel': 'Cancel',
  'alerts.errors.noTarget': 'Pick at least one group or screen.',
  'alerts.errors.noContent': 'Add the alert content first.',
  'alerts.errors.invalidUrl': 'Enter a valid http(s) URL.',
  'alerts.toast.sent': 'Sent to {count} screens.',
  'alerts.toast.failed': 'Broadcast failed: {error}',
  'onboarding.badge.label': 'Sample',
  'onboarding.badge.tooltip': 'Sample content from onboarding.',
};

function interpolate(
  template: string,
  vars?: Record<string, string | number>,
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`,
  );
}

vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const fullKey = `${ns}.${key}`;
      const template = CATALOG[fullKey] ?? fullKey;
      return interpolate(template, vars);
    },
  useLocale: (): string => 'en',
}));

import { AlertComposerDialog } from '../AlertComposerDialog';
import { screensKeys } from '@/hooks/useScreens';
import { listAllScreens } from '@/lib/screens-api';
import { broadcastAlert } from '@/lib/alerts-api';

const ORG_ID = 'org-uuid-1';
const listAllScreensMock = listAllScreens as unknown as Mock;
const broadcastAlertMock = broadcastAlert as unknown as Mock;

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-uuid-1',
    organizationId: ORG_ID,
    name: 'Lobby Screen',
    slug: 'lobby-screen-a7k3',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    isSample: false,
    locked: false,
    lastSeenAt: null,
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-07-20T12:00:00.000Z',
    updatedAt: '2026-07-21T09:58:00.000Z',
    ...overrides,
  };
}

function broadcastSummaryFixture(): AlertBroadcastSummary {
  return {
    id: 'alert-uuid-1',
    organizationId: ORG_ID,
    scope: AlertScope.ALL,
    status: AlertStatus.ACTIVE,
    source: AlertSource.MANUAL,
    contentKind: AlertContentKind.DESIGN,
    contentLabel: 'Custom message',
    severity: AlertSeverity.WARNING,
    message: 'Evacuate now',
    url: null,
    screenCount: 1,
    durationSec: 300,
    autoRestore: true,
    startedAt: '2026-07-22T18:00:00.000Z',
    expiresAt: '2026-07-22T18:05:00.000Z',
    clearedAt: null,
    createdByUserId: 'user-uuid-1',
    createdByLabel: 'QA Operator',
  };
}

/**
 * Renders the dialog inside a fresh QueryClient and waits for the screens
 * query to SETTLE (success), so `validate()`'s loaded/loading distinction is
 * deterministic. The Dialog renders into a Radix portal on `document.body`,
 * so all queries go against the whole document.
 */
async function renderDialog(): Promise<QueryClient> {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AlertComposerDialog open onOpenChange={vi.fn()} />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(queryClient.getQueryState(screensKeys.full(ORG_ID))?.status).toBe(
      'success',
    );
  });
  return queryClient;
}

function clickButtonByText(text: string): void {
  const button = Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('button'),
  ).find((b) => (b.textContent ?? '').trim() === text);
  if (!button) throw new Error(`button "${text}" not found`);
  fireEvent.click(button);
}

function typeMessage(text: string): void {
  const textarea = document.body.querySelector<HTMLTextAreaElement>(
    'textarea[placeholder="Alert message"]',
  );
  if (!textarea) throw new Error('message textarea not found');
  fireEvent.change(textarea, { target: { value: text } });
}

describe('AlertComposerDialog — sample-screen targeting (ADR 171)', () => {
  beforeEach(() => {
    listAllScreensMock.mockReset();
    broadcastAlertMock.mockReset();
    broadcastAlertMock.mockResolvedValue(broadcastSummaryFixture());
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a sample screen in the SCREENS picker with the sample badge', async () => {
    listAllScreensMock.mockResolvedValue([
      screenFixture(),
      screenFixture({
        id: 'screen-uuid-sample',
        name: 'Sample Menu Screen',
        slug: 'sample-menu-screen',
        isSample: true,
      }),
    ]);

    await renderDialog();
    clickButtonByText('Specific screens');

    await waitFor(() => {
      expect(document.body.textContent ?? '').toContain('Sample Menu Screen');
    });
    // The real screen is pickable too — samples are no longer filtered out.
    expect(document.body.textContent ?? '').toContain('Lobby Screen');

    const badges = document.body.querySelectorAll(
      '[data-testid="sample-badge"]',
    );
    expect(badges).toHaveLength(1);
    // The badge sits inside the sample screen's picker row, not the real one.
    const row = badges[0]?.closest('label');
    expect(row?.textContent ?? '').toContain('Sample Menu Screen');
  });

  it('blocks an ALL-scope submit client-side when the org has zero screens (loaded)', async () => {
    listAllScreensMock.mockResolvedValue([]);

    await renderDialog();
    typeMessage('Fire drill — evacuate now.');
    clickButtonByText('Broadcast now');

    await waitFor(() => {
      const error = document.body.querySelector('[role="alert"]');
      expect(error?.textContent ?? '').toContain(
        'No screens in this workspace yet. Add or pair a screen first.',
      );
    });
    expect(broadcastAlertMock).not.toHaveBeenCalled();
  });

  it('broadcasts ALL scope for an org whose only screens are samples', async () => {
    listAllScreensMock.mockResolvedValue([
      screenFixture({
        id: 'screen-uuid-sample',
        name: 'Sample Menu Screen',
        slug: 'sample-menu-screen',
        isSample: true,
      }),
    ]);

    await renderDialog();
    typeMessage('Fire drill — evacuate now.');
    clickButtonByText('Broadcast now');

    await waitFor(() => {
      expect(broadcastAlertMock).toHaveBeenCalledTimes(1);
    });
    expect(broadcastAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({ scope: AlertScope.ALL }),
    );
    // ALL scope carries no explicit target list.
    const payload = broadcastAlertMock.mock.calls[0]?.[0] as
      | Record<string, unknown>
      | undefined;
    if (!payload) throw new Error('broadcastAlert payload missing');
    expect(payload.target).toBeUndefined();
    // No client-side form error was raised.
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });
});
