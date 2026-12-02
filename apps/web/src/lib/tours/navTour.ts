'use client';

import { NAV_TOUR_IDS } from '@/components/layout/sidebar';
import type { TourDefinition } from './types';

/**
 * The global onboarding walkthrough. Mirrors the sidebar IA and the
 * content pipeline: Media → Designs → Compositions → Playlists →
 * Video walls → Screens → Schedules.
 *
 * ⚠️ ORDER CONTRACT: the `target` of each step MUST be a strict
 * top-to-bottom SUBSEQUENCE of the sidebar nav order (the spotlight only
 * ever moves DOWN the rail, never jumping back up). The authoritative
 * order is `NAV_TOUR_IDS` exported from the sidebar — the sidebar places
 * `playlists` (href '/playlists') ABOVE `video-walls` (group key
 * 'layouts', href '/video-walls'), so the tour visits Playlists BEFORE
 * Video walls. The dev assertion below fails loudly if a future sidebar
 * reorder breaks this.
 *
 * Each step spotlights a sidebar nav link (`data-tour-id="<id>"` on the
 * link's <li>) and — crucially — carries an `isComplete` behaviour
 * predicate so the step auto-advances when the user actually goes to the
 * route it points at (or creates the entity it asks for) rather than only
 * when they click Next (item 22). Steps that anchor on a sidebar link set
 * `sidebarTarget: true` so the engine can open the mobile drawer (where the
 * rail is an off-screen translateX drawer) before measuring the anchor.
 *
 * Strings are NOT inlined here; `titleKey`/`bodyKey` resolve under the
 * `onboarding.nav.steps.*` i18n namespace (the orchestrator localizes).
 */
export const NAV_TOUR: TourDefinition = {
  id: 'nav',
  namespace: 'onboarding.nav',
  allowNavigation: true,
  steps: [
    {
      id: 'media',
      target: 'media',
      sidebarTarget: true,
      titleKey: 'steps.media.title',
      bodyKey: 'steps.media.body',
      routeHint: '/media',
      // Advance once the operator is on (or past) the media library OR
      // has uploaded at least one asset.
      isComplete: (ctx) =>
        ctx.pathname?.startsWith('/media') === true || ctx.mediaCount > 0,
    },
    {
      id: 'designs',
      target: 'designs',
      sidebarTarget: true,
      titleKey: 'steps.designs.title',
      bodyKey: 'steps.designs.body',
      routeHint: '/designs',
      isComplete: (ctx) =>
        ctx.pathname?.startsWith('/designs') === true || ctx.designCount > 0,
    },
    {
      id: 'compositions',
      target: 'compositions',
      sidebarTarget: true,
      titleKey: 'steps.compositions.title',
      bodyKey: 'steps.compositions.body',
      routeHint: '/compositions',
      isComplete: (ctx) =>
        ctx.pathname?.startsWith('/compositions') === true ||
        ctx.compositionCount > 0,
    },
    {
      id: 'playlists',
      target: 'playlists',
      sidebarTarget: true,
      titleKey: 'steps.playlists.title',
      bodyKey: 'steps.playlists.body',
      routeHint: '/playlists',
      isComplete: (ctx) =>
        ctx.pathname?.startsWith('/playlists') === true ||
        ctx.playlistCount > 0,
    },
    {
      // Video walls sits BELOW Playlists in the sidebar ('layouts' group);
      // visit it after Playlists so the spotlight only ever moves DOWN the rail.
      id: 'video-walls',
      target: 'video-walls',
      sidebarTarget: true,
      titleKey: 'steps.videoWalls.title',
      bodyKey: 'steps.videoWalls.body',
      routeHint: '/video-walls',
      isComplete: (ctx) => ctx.pathname?.startsWith('/video-walls') === true,
    },
    {
      id: 'screens',
      target: 'screens',
      sidebarTarget: true,
      titleKey: 'steps.screens.title',
      bodyKey: 'steps.screens.body',
      routeHint: '/screens',
      isComplete: (ctx) =>
        ctx.pathname?.startsWith('/screens') === true || ctx.screenCount > 0,
    },
    {
      id: 'schedules',
      target: 'schedules',
      sidebarTarget: true,
      titleKey: 'steps.schedules.title',
      bodyKey: 'steps.schedules.body',
      routeHint: '/schedules',
      isComplete: (ctx) => ctx.pathname?.startsWith('/schedules') === true,
    },
  ],
};

/**
 * Returns true iff every nav-tour step `target` appears, in order, within
 * `NAV_TOUR_IDS` (the sidebar's top-to-bottom order) — i.e. the tour walks
 * the rail strictly downward. Pure + exported so a unit test can assert it
 * without re-deriving the rule. (Designer-style targets without a sidebar
 * counterpart are skipped: the nav tour has none, but the check stays safe
 * by only requiring presence-in-order of targets that ARE sidebar ids.)
 */
export function isNavTourOrderValid(): boolean {
  let cursor = 0;
  for (const step of NAV_TOUR.steps) {
    const found = NAV_TOUR_IDS.indexOf(step.target, cursor);
    if (found === -1) {
      // Target is not a sidebar id at/after the cursor. If it's not a
      // sidebar id at all, ignore it; otherwise the order is broken.
      if (!NAV_TOUR_IDS.includes(step.target)) continue;
      return false;
    }
    cursor = found + 1;
  }
  return true;
}

// Dev-time drift guard: fail loudly in development if a sidebar reorder
// breaks the "spotlight only moves down" contract. Stripped in production
// builds (NODE_ENV === 'production') so it costs nothing live.
if (process.env.NODE_ENV !== 'production' && !isNavTourOrderValid()) {
  // eslint-disable-next-line no-console
  console.error(
    '[navTour] Step order is no longer a top-to-bottom subsequence of the ' +
      'sidebar nav order (NAV_TOUR_IDS). Reorder NAV_TOUR.steps to match ' +
      'apps/web/src/components/layout/sidebar.tsx NAV_GROUPS.',
  );
}
