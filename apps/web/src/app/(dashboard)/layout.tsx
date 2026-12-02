'use client';

import { useRef, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useUIStore } from '@/stores/uiStore';
import { useAuthStore } from '@/stores/authStore';
import { resetDomainStores } from '@/stores/resetDomainStores';
import { AuthGate } from '@/components/layout/auth-gate';
import { Sidebar } from '@/components/layout/sidebar';
import { Topbar } from '@/components/layout/topbar';
import { WorkflowStepper } from '@/components/layout/WorkflowStepper';
import { WORKFLOW_STAGE_PATH_PREFIXES } from '@/hooks/useWorkflowProgress';
import { UpgradePromptHost } from '@/components/billing/upgrade-prompt';
import { ApproachingLimitBanner } from '@/components/billing/approaching-limit-banner';
import { TourEngine } from '@/components/onboarding/TourEngine';
import { ActiveAlertBanner } from '@/components/alerts/ActiveAlertBanner';
import { OnboardingTourLauncher } from '@/components/onboarding/OnboardingTourLauncher';
import { WelcomeLauncher } from '@/components/onboarding/WelcomeLauncher';
import { WorkspaceChooser } from '@/components/membership/WorkspaceChooser';
import { useScreensSocket } from '@/hooks/useScreensSocket';
import { useAutoCollapseSidebar } from '@/hooks/useAutoCollapseSidebar';
import { useClearBulkSelectionOnRouteChange } from '@/hooks/useClearBulkSelectionOnRouteChange';
import { CommandPalette } from '@/components/shared/command-palette/CommandPalette';

// HMR-poke 2026-05-01: ensure dev server re-picks up the layout edit.
/**
 * The WorkflowStepper renders only on the build/compose/operate routes —
 * Media → Designs → Playlists → Screens → Schedules (plus their nested
 * pages and the Templates/Groups shortcuts). Other dashboard surfaces
 * have their own wayfinders:
 *   - /dashboard       : the home page already shows <NextSteps />
 *   - /team /billing /settings : Account section, not part of the build flow
 *   - /analytics /recordings   : Insights section, read-only output of the flow
 *   - /oauth-callback /auth/*  : transient auth chrome
 */
/**
 * The WorkflowStepper is wayfinding for first-creation flows, NOT
 * persistent dashboard chrome. It renders on build/compose/operate
 * routes only when one of these is true:
 *
 *   1. The onboarding tour is active (`tourActive`) — the tutorial
 *      explicitly references the stepper as a wayfinder.
 *   2. The user pinned it via the topbar's "Show setup checklist"
 *      toggle (`stepperPinned`) — useful when they come back later
 *      to start a new design / playlist / etc.
 *
 * Default: hidden, so normal browsing isn't taxed by the strip.
 */
function isOnWorkflowRoute(pathname: string | null): boolean {
  if (!pathname) return false;
  return WORKFLOW_STAGE_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix + '/'),
  );
}

interface DashboardLayoutProps {
  children: ReactNode;
}

/**
 * Session 6.1 Track B — adds `?embed=1` chromeless mode so the designer
 * can be iframed inside the player portal without sidebar/topbar clutter.
 *
 * Hook-rules: every hook (`useUIStore`, `useSearchParams`) is called
 * unconditionally at the top. Only the returned JSX branches on the
 * `embed` query param, so React's call order is stable across renders.
 */
export default function DashboardLayout({
  children,
}: DashboardLayoutProps): JSX.Element {
  // Render the server-default (expanded) width until persist has
  // rehydrated. Otherwise the first paint would use `false` and the
  // post-hydration paint could flip to `true`, causing a layout jump
  // and an SSR/CSR HTML mismatch warning.
  const hydrated = useUIStore((state) => state.hydrated);
  const collapsedRaw = useUIStore((state) => state.sidebarCollapsed);
  const collapsed = hydrated ? collapsedRaw : false;
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const embed = searchParams?.get('embed') === '1';
  const tourActive = useUIStore((state) => state.tourActive);
  const stepperPinned = useUIStore((state) => state.stepperPinned);
  const showStepper =
    isOnWorkflowRoute(pathname) && (tourActive || stepperPinned);

  if (embed) {
    return (
      <AuthGate>
        <EmbedShell>{children}</EmbedShell>
      </AuthGate>
    );
  }

  return (
    <AuthGate>
      <DashboardShell collapsed={collapsed} showStepper={showStepper}>
        {children}
      </DashboardShell>
    </AuthGate>
  );
}

/**
 * Chromeless wrapper for `?embed=1`. Intentionally skips the screens
 * WebSocket subscription (dashboard-scoped) and the upgrade-prompt host
 * (also dashboard-scoped). The designer component owns its own padding.
 */
function EmbedShell({ children }: { children: ReactNode }): JSX.Element {
  return (
    <main
      data-testid="embed-shell"
      className="min-h-screen bg-bg-primary text-text-primary"
    >
      {children}
    </main>
  );
}

function DashboardShell({
  collapsed,
  showStepper,
  children,
}: {
  collapsed: boolean;
  showStepper: boolean;
  children: ReactNode;
}): JSX.Element {
  // --- Org-switch staleness guard -----------------------------------------
  // The domain stores (designs, screens, media, …) and the TanStack Query
  // cache are populated by the ACTIVE org's API responses and survive a switch
  // (they're module singletons, not persisted but not route-scoped either).
  // Without a flush, switching organizations would leave the prior org's rows
  // resident and a list could paint them — a cross-tenant content leak in the
  // UI.
  //
  // Signage is ORG-WIDE, so this guard watches `activeOrgId` ONLY — switching
  // the active SITE must NOT flush/remount the dashboard (a site is just a
  // location tag on screens; the Kiosk hooks key on `activeSiteId` themselves,
  // so the Kiosk section still refetches on a site switch). When `activeOrgId`
  // changes we (1) reset every scoped domain store and (2) clear the whole
  // query cache — both synchronously, in render, BEFORE the keyed subtree below
  // re-renders — then (3) key the dashboard subtree on `activeOrgId` so React
  // remounts it and every list / detail page refetches against the new org. The
  // flush is idempotent and only fires on an actual change, so it's safe to
  // evaluate each render.
  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const scopeKey = activeOrgId ?? '__no-org__';
  const queryClient = useQueryClient();
  const prevScopeKeyRef = useRef<string>(scopeKey);
  if (prevScopeKeyRef.current !== scopeKey) {
    prevScopeKeyRef.current = scopeKey;
    resetDomainStores();
    queryClient.clear();
  }

  // Auto-collapse the sidebar to its 72-px rail between md and lg
  // (768–1023 px) so tablet users get more horizontal content room.
  // Honors a manual user toggle for the rest of the session.
  useAutoCollapseSidebar();
  // Mobile: sidebar is a drawer, content fills the viewport (no fixed left margin).
  // Desktop (md+): sidebar takes up `desktopMargin`, content is offset. Rem so it
  // scales with the user's root font-size (browser zoom + a11y).
  const desktopMargin = collapsed ? 4.5 : 16.25;
  return (
    <div className="min-h-screen bg-bg-primary text-text-primary">
      <Sidebar />
      <div
        style={{ ['--sc-sidebar-w' as string]: `${desktopMargin}rem` }}
        className="flex min-h-screen flex-col transition-[margin] duration-200 ease-out md:ml-[var(--sc-sidebar-w)]"
      >
        <Topbar />
        {/* P2 — org-wide Emergency Alert banner. Self-hides when no alert is
            active; sits below the topbar so the takeover + one-click clear are
            visible on every dashboard page. */}
        <ActiveAlertBanner />
        {showStepper ? <WorkflowStepper /> : null}
        {/* Keyed on `activeOrgId`: an org switch remounts the whole content
            subtree (and the per-org screens socket) so nothing from the prior
            org can survive into the new render. A site switch does NOT remount —
            signage is org-wide. */}
        <DashboardContent key={scopeKey}>
          {children}
        </DashboardContent>
      </div>
      <UpgradePromptHost />
      {/* Gentle, dismissible "approaching limit" expansion nudge. Sits beside
          the hard upgrade-prompt host but never blocks anything — it only
          appears at 80–99% of a metered quota and stands down at ≥ 100%
          (where UpgradePromptHost takes over). */}
      <ApproachingLimitBanner />
      <WorkspaceChooser />
      <WelcomeLauncher />
      <OnboardingTourLauncher />
      <TourEngine />
      {/* Global ⌘K / Ctrl+K jump-to (Phase 5, ADR 192) — mounted once here so
          it works from every dashboard route, not just list pages. */}
      <CommandPalette />
    </div>
  );
}

/**
 * Org-scoped content subtree. Mounted under a `key={activeOrgId}` so an org
 * switch fully remounts it — that resubscribes the dashboard screens socket
 * for the new org and forces every child list/detail page to refetch from a
 * cleared cache, guaranteeing no cross-org content flashes after a switch.
 */
function DashboardContent({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  // Per-org dashboard WebSocket subscription; remounts (and so resubscribes)
  // when the org changes via the parent's `key`.
  useScreensSocket();
  // Bulk-select state is route-scoped: leaving a list page drops every
  // checked id so a stale selection never bleeds across resources.
  useClearBulkSelectionOnRouteChange();
  return <main className="flex-1 p-3 sm:p-4 md:p-6 lg:p-8">{children}</main>;
}

