import { ListPageSkeleton } from '@/components/shared/skeletons';

/**
 * Route-level loading UI for `/designs`. Next renders this INSTANTLY
 * on navigation while the page's JS chunk loads, so the click never
 * feels frozen. Once the page mounts, its own loading branch keeps
 * showing the same `ListPageSkeleton` until the API responds — no
 * spinner flash, just placeholders that fill in.
 *
 * Designs default to the Icons view (16:9 previews), so the skeleton
 * mirrors that. When the user has switched to Details, their stored
 * view-mode prevails on the real render — the route-transition
 * preview will momentarily show Icons; that single-paint mismatch is
 * acceptable since the SSR has no access to the persisted prefs and
 * the alternative (defer everything to client) is exactly the
 * "frozen page" we're fixing.
 */
export default function DesignsLoading(): JSX.Element {
  return <ListPageSkeleton viewMode="icons" count={8} aspect="16/9" />;
}
