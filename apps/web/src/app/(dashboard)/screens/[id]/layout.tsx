'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { useQueryClient } from '@tanstack/react-query';
import { Alert } from '@/components/shared/alert';
import { QueryError } from '@/components/shared/query-error';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { ScreenDetailTopBar } from '@/components/screens/ScreenDetailTopBar';
import { ScreenDetailSections } from '@/components/screens/ScreenDetailSections';
import { ScreenDetailProvider } from '@/components/screens/ScreenDetailProvider';
import { RegenerateCodeModal } from '@/components/screens/RegenerateCodeModal';
import { getScreen, updateScreen, deleteScreen } from '@/lib/screens-api';
import { screensKeys, useScreenQuery, useScreenGroupsQuery } from '@/hooks/useScreens';
import { useScreensStore, useScreen } from '@/stores/screensStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import { useBreadcrumbLabel } from '@/hooks/useBreadcrumbLabel';
import { screenRouteSubPath } from '@/lib/screen-route';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { useAuthStore } from '@/stores/authStore';

/**
 * Screen-detail shell — the ONLY caller of `useScreenQuery` in this subtree.
 *
 * Next.js does not remount a layout when navigating between its own route
 * children, so moving from `/settings` → `/settings/display` does not refire
 * the query (or reset the delete-arm timer, or close the pairing modal). Every
 * sub-page reads the resolved screen from `ScreenDetailProvider` instead of
 * fetching its own copy.
 *
 * No `loading.tsx` accompanies this layout: the fetch is client-side TanStack,
 * so a Suspense boundary would never fire for it. The inline `<LoadingSpinner />`
 * below is the real loading state.
 *
 * Note that `error.tsx` in THIS segment does not cover this file — Next.js
 * routes a layout's own throw to the PARENT segment's boundary, which is why
 * `screens/error.tsx` exists alongside `screens/[id]/error.tsx`.
 */
export default function ScreenDetailLayout({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const id = params?.id;
  // After the initial fetch we pin the lookup to the canonical UUID so a slug
  // rename (which silently rewrites the URL via history.replaceState on the
  // Advanced settings page) doesn't orphan the `screen` ref.
  const [resolvedId, setResolvedId] = useState<string | null>(null);
  const screen = useScreen(resolvedId ?? id);

  // The screen name labels the IDENTIFIER crumb (`/screens/<id>`), never the
  // deepest one: this layout stays mounted while the settings sub-pages render
  // below it, so the deepest crumb is "Settings" or "Display", and overriding
  // it would erase the section name and print the screen twice.
  //
  // Derived from `pathname`, not `params.id`: after a slug rename the route
  // param still holds the OLD slug while the topbar builds its crumbs from the
  // NEW pathname — the two identifiers must agree or the override matches
  // nothing and the crumb silently falls back to the raw slug.
  const identifierCrumbHref = useMemo<string | null>(() => {
    if (!pathname) return null;
    const sub = screenRouteSubPath(pathname);
    if (sub === null) return null;
    return sub === '' ? pathname : pathname.slice(0, pathname.length - sub.length);
  }, [pathname]);
  useBreadcrumbLabel(screen?.name, identifierCrumbHref);

  const t = useTranslations('screens');
  const getErrorMessage = useErrorMessage();
  const activeOrgSlug = useAuthStore((state) =>
    state.organizations.find((o) => o.id === state.activeOrgId)?.slug,
  );

  const [regenOpen, setRegenOpen] = useState(false);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [toggling, setToggling] = useState(false);

  // Screen + groups flow through TanStack Query (org-keyed, store-seeding).
  // `useScreenQuery` upserts the fetched screen into the store, which the
  // `useScreen(resolvedId ?? id)` read above (and the live socket) tracks.
  const screenQuery = useScreenQuery(id);
  // Groups back the General settings group picker via `useGroupsList`. It is
  // fetched HERE, not on that sub-page, so the store is seeded regardless of
  // which sub-page the operator lands on first; we don't gate the page on it —
  // a slow / failed groups fetch leaves the picker empty but never blocks the
  // screen.
  useScreenGroupsQuery();

  // Once the screen resolves, pin the lookup to its canonical UUID. Reset the
  // pin whenever the route id changes so navigating between screens
  // re-resolves cleanly.
  useEffect(() => {
    setResolvedId(null);
  }, [id]);
  useEffect(() => {
    if (screenQuery.data) setResolvedId(screenQuery.data.id);
  }, [screenQuery.data]);

  // Gate on the DATA, not on the fetch. The query is keyed on the raw URL
  // identifier while every nav href is built from `screen.slug`, so a screen
  // reached by UUID and then navigated within (or renamed, which rewrites the
  // URL) flips the key and reports `isLoading` again for a screen we already
  // hold in the store. Spinning there would unmount the topbar, the rail, the
  // provider and the open form — losing CollapsibleSection state and scroll
  // position — for a round trip whose answer we already have. The refetch still
  // runs in the background and upserts on arrival.
  const loading = screenQuery.isLoading && !screen;
  const screenNotFound =
    screenQuery.isError &&
    screenQuery.error instanceof ApiError &&
    screenQuery.error.status === 404;

  useEffect(() => {
    if (!deleteArmed) return;
    const handle = window.setTimeout(() => setDeleteArmed(false), 3000);
    return () => window.clearTimeout(handle);
  }, [deleteArmed]);

  // Handlers are hoisted ABOVE the early-return guards and wrapped in
  // `useCallback` deliberately: they are handed to `ScreenDetailProvider`,
  // whose memo — and with it every settings card consuming the context — only
  // holds while their identities are stable. Declared below the guards as plain
  // function expressions they were rebuilt on every render (every `toggling`
  // flip, every heartbeat), so the context value changed identity each time and
  // the memo was dead code. Each therefore re-checks `screen` itself, since at
  // hook-call time the guards have not run.
  const screenId = screen?.id;
  const screenEnabled = screen?.enabled;

  const handleDelete = useCallback(async (): Promise<void> => {
    if (!screenId) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setDeleting(true);
    try {
      await deleteScreen(screenId);
      useScreensStore.getState().removeScreen(screenId);
      // Re-page the screens list + refresh counters so the deleted screen
      // doesn't linger in a cached infinite-query page on the list view.
      void queryClient.invalidateQueries({ queryKey: screensKeys.all(activeOrgId) });
      // Phase 4 #8 (ADR 191): bump the workflow stepper's generation so
      // "has any screen" stops reading stale for up to 60s.
      useWorkflowProgressStore.getState().bumpGeneration();
      notify.success(t('detail.toast.deleted'));
      router.push('/screens');
      // `deleting` deliberately stays true through the navigation — see the
      // delete-in-flight guard below.
    } catch (err: unknown) {
      notify.error(t('detail.toast.deleteFailed', { reason: getErrorMessage(err) }));
      setDeleting(false);
      setDeleteArmed(false);
    }
  }, [screenId, deleteArmed, queryClient, activeOrgId, t, router, getErrorMessage]);

  const handleToggleEnabled = useCallback(async (): Promise<void> => {
    if (!screenId) return;
    setToggling(true);
    try {
      const updated = await updateScreen(screenId, { enabled: !screenEnabled });
      useScreensStore.getState().upsertScreen(updated);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      notify.error(t('detail.toast.updateFailed', { reason: msg }));
    } finally {
      setToggling(false);
    }
  }, [screenId, screenEnabled, t]);

  // After the operator unlocks a paired screen, re-fetch the canonical UUID so
  // `locked` flips and the regenerate-code button replaces the unlock button.
  // Exposed to route children as `refreshScreen`.
  const handleRefreshScreen = useCallback((): void => {
    const refetchId = screenId ?? id;
    if (!refetchId) return;
    void getScreen(refetchId)
      .then((fresh) => useScreensStore.getState().upsertScreen(fresh))
      .catch((err: unknown) => notify.error(getErrorMessage(err)));
  }, [screenId, id, getErrorMessage]);

  // After a successful claim through the modal, re-fetch so `locked` flips
  // and the claim affordance gives way to the live "Now Playing" state.
  const handlePaired = useCallback((): void => {
    const refetchId = screenId ?? id;
    if (!refetchId) return;
    void getScreen(refetchId)
      .then((fresh) => useScreensStore.getState().upsertScreen(fresh))
      .catch(() => {
        // Non-fatal: the live socket also patches the screen on bind; a
        // failed refresh just delays the `locked` flip by one socket tick.
      });
  }, [screenId, id]);

  const openRegenerate = useCallback((): void => setRegenOpen(true), []);

  if (!id) {
    return (
      <div className="mx-auto max-w-3xl">
        <Alert variant="error">{t('detail.error.missingId')}</Alert>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <LoadingSpinner />
      </div>
    );
  }

  // Delete in flight: `removeScreen` drops the record from the store
  // synchronously while `router.push('/screens')` navigates on a later tick, so
  // for at least one render we are still mounted with no `screen`. Falling into
  // the error branch there flashes a red "Screen unavailable" banner over the
  // whole subtree — topbar, navs and content — right next to the "Screen
  // deleted" success toast. Hold the spinner until the navigation lands.
  if (deleting && !screen) {
    return (
      <div className="flex items-center justify-center py-24">
        <LoadingSpinner />
      </div>
    );
  }

  if (screenQuery.isError && !screenNotFound) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <QueryError
          testId="screen-detail-error"
          error={screenQuery.error}
          onRetry={() => void screenQuery.refetch()}
        />
      </div>
    );
  }

  if (screenNotFound || !screen) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Alert variant="error">{t('detail.error.unavailable')}</Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl">
      <ScreenDetailTopBar
        screen={screen}
        backLabel={t('detail.backLink')}
        toggling={toggling}
        onToggleEnabled={handleToggleEnabled}
        onRegeneratePairing={openRegenerate}
        onDelete={handleDelete}
        deleteArmed={deleteArmed}
        deleting={deleting}
      />

      {/* ONE rail for all four sections (Overview | General | Display |
          Advanced), living here rather than one level down so it wraps the
          index route too. It also carries the unsaved-changes guard, which has
          to sit above every section it can navigate away from. */}
      <ScreenDetailSections screen={screen}>
        <ScreenDetailProvider
          screen={screen}
          orgSlug={activeOrgSlug}
          refreshScreen={handleRefreshScreen}
          openRegenerate={openRegenerate}
          onDelete={handleDelete}
          deleteArmed={deleteArmed}
          deleting={deleting}
        >
          {children}
        </ScreenDetailProvider>
      </ScreenDetailSections>

      <RegenerateCodeModal
        screenId={screen.id}
        screenName={screen.name}
        screenSlug={screen.slug}
        orgSlug={activeOrgSlug}
        open={regenOpen}
        onOpenChange={setRegenOpen}
        onPaired={handlePaired}
      />
    </div>
  );
}
