import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// -----------------------------------------------------------------------------
// Module-level mocks. The dashboard layout pulls in navigation hooks, zustand
// stores, auth-gate, sidebar/topbar, upgrade-prompt host, and a socket hook —
// none of which are relevant to the embed-branch test. Swap them all for
// lightweight stubs so the render pipeline stays deterministic.
// -----------------------------------------------------------------------------

const searchParamsMock = { get: vi.fn<(...args: [string]) => string | null>() };
// Layout now also calls usePathname() to gate the WorkflowStepper.
// Default to a non-build-flow path ("/dashboard") so the stepper stays
// hidden — embed-branch tests only care about sidebar/topbar/embed-shell.
const pathnameMock = vi.fn<(...args: []) => string | null>(() => '/dashboard');

vi.mock('next/navigation', () => ({
  useSearchParams: (): { get: (key: string) => string | null } =>
    searchParamsMock,
  usePathname: (): string | null => pathnameMock(),
  // TourEngine calls useRouter() to push to a hint route on step entry.
  // The tour itself is mocked-out below, but its import-time call to
  // useRouter still resolves through this stub.
  useRouter: (): { push: (url: string) => void; replace: (url: string) => void } => ({
    push: (): void => undefined,
    replace: (): void => undefined,
  }),
}));

vi.mock('@/components/layout/WorkflowStepper', () => ({
  WorkflowStepper: (): JSX.Element => <div data-testid="workflow-stepper" />,
}));

vi.mock('@/stores/uiStore', () => ({
  useUIStore: (selector: (state: { sidebarCollapsed: boolean }) => unknown) =>
    selector({ sidebarCollapsed: false }),
}));

vi.mock('@/components/layout/auth-gate', () => ({
  AuthGate: ({ children }: { children: React.ReactNode }): JSX.Element => (
    <div data-testid="auth-gate">{children}</div>
  ),
}));

vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: (): JSX.Element => <aside data-testid="sidebar" />,
}));

vi.mock('@/components/layout/topbar', () => ({
  Topbar: (): JSX.Element => <header data-testid="topbar" />,
}));

vi.mock('@/components/onboarding/TourEngine', () => ({
  TourEngine: (): null => null,
}));

vi.mock('@/components/onboarding/OnboardingTourLauncher', () => ({
  OnboardingTourLauncher: (): null => null,
}));

vi.mock('@/components/billing/upgrade-prompt', () => ({
  UpgradePromptHost: (): JSX.Element => (
    <div data-testid="upgrade-prompt-host" />
  ),
}));

// The non-embed branch renders ActiveAlertBanner, which calls
// useTranslations('alerts') and would need a NextIntlClientProvider. Stub it
// like the other layout children — this test only asserts the shell branches.
vi.mock('@/components/alerts/ActiveAlertBanner', () => ({
  ActiveAlertBanner: (): null => null,
}));

// WorkspaceChooser (ADR 182) calls useTranslations('membership.chooser') at
// the top, so stub it like the other intl-dependent layout children — this
// test only asserts the embed/non-embed shell branches.
vi.mock('@/components/membership/WorkspaceChooser', () => ({
  WorkspaceChooser: (): null => null,
}));

// CommandPalette (Phase 5, ADR 192) calls useTranslations() at the top —
// stub it like the other intl-dependent layout children above; its own
// behaviour is covered by CommandPalette.test.tsx.
vi.mock('@/components/shared/command-palette/CommandPalette', () => ({
  CommandPalette: (): null => null,
}));

vi.mock('@/hooks/useScreensSocket', () => ({
  useScreensSocket: (): void => {
    // no-op in tests
  },
}));

vi.mock('@/hooks/useAutoCollapseSidebar', () => ({
  useAutoCollapseSidebar: (): void => {
    // no-op in tests — exercised in dedicated hook tests
  },
}));

// eslint-disable-next-line import/first, @typescript-eslint/no-var-requires
import DashboardLayout from '../../../app/(dashboard)/layout';

// The layout calls useQueryClient() (to clear the cache on org switch), so the
// rendered tree needs a QueryClientProvider in scope. Mirror the project's
// existing page-test pattern (recordings-page.test.tsx) — a fresh client per
// render with retries/cache disabled for determinism.
function renderLayout(): ReturnType<typeof render> {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <DashboardLayout>
        <div data-testid="child">inner</div>
      </DashboardLayout>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  searchParamsMock.get.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('Dashboard layout — embed mode branch', () => {
  it('hides Sidebar and Topbar when ?embed=1', () => {
    searchParamsMock.get.mockImplementation((key: string) =>
      key === 'embed' ? '1' : null,
    );
    const { queryByTestId, getByTestId } = renderLayout();
    expect(getByTestId('auth-gate')).toBeDefined();
    expect(getByTestId('embed-shell')).toBeDefined();
    expect(getByTestId('child')).toBeDefined();
    expect(queryByTestId('sidebar')).toBeNull();
    expect(queryByTestId('topbar')).toBeNull();
    expect(queryByTestId('upgrade-prompt-host')).toBeNull();
  });

  it('renders Sidebar and Topbar when the embed param is absent', () => {
    searchParamsMock.get.mockReturnValue(null);
    const { queryByTestId, getByTestId } = renderLayout();
    expect(getByTestId('auth-gate')).toBeDefined();
    expect(getByTestId('sidebar')).toBeDefined();
    expect(getByTestId('topbar')).toBeDefined();
    expect(getByTestId('upgrade-prompt-host')).toBeDefined();
    expect(queryByTestId('embed-shell')).toBeNull();
  });

  it('does NOT enter embed mode for embed=0 (strict "1" equality)', () => {
    searchParamsMock.get.mockImplementation((key: string) =>
      key === 'embed' ? '0' : null,
    );
    const { queryByTestId, getByTestId } = renderLayout();
    expect(getByTestId('sidebar')).toBeDefined();
    expect(getByTestId('topbar')).toBeDefined();
    expect(queryByTestId('embed-shell')).toBeNull();
  });
});
