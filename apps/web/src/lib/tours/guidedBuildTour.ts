'use client';

import { NAV_TOUR_IDS } from '@/components/layout/sidebar';
import type { TourDefinition } from './types';

/**
 * The guided build walkthrough (item 22 / SA-22). Unlike the nav tour — which
 * is a guided GRAND TOUR of where things live — this tour coaches a brand-new
 * owner through actually CREATING their first content, one step at a time:
 *
 *   Upload media → Create a design → Build a composition →
 *   Order a playlist → Pair a screen.
 *
 * It is launched from the welcome handoff when the owner chose "Build it with
 * me" or "Both" (see WelcomeDialog / WelcomeLauncher), and is also available
 * on demand from the Help center.
 *
 * Behaviour-driven, non-forcing: each step anchors on the matching sidebar nav
 * link and carries an `isComplete` predicate that fires the engine's
 * edge-triggered auto-advance the moment the user actually creates the entity
 * the step asks for (mediaCount→designCount→…). Because the step is satisfied
 * by a COUNT going from 0→1 (not merely by visiting the route), the operator
 * has to DO the action — the spotlight follows them as they build, rather than
 * route-jumping ahead of them. `allowNavigation: true` so the engine can still
 * push each step's `routeHint`, landing them on the right section to act.
 *
 * ⚠️ ORDER CONTRACT: like NAV_TOUR, every `target` is a sidebar nav id and the
 * step order is a strict top-to-bottom SUBSEQUENCE of `NAV_TOUR_IDS` (the
 * spotlight only ever moves DOWN the rail). This tour skips video-walls +
 * schedules (optional/advanced for a first build) — a subsequence, not the
 * full sequence. `isGuidedBuildTourOrderValid` below + a unit test guard it.
 *
 * Strings resolve under the `onboarding.guided.steps.*` i18n namespace.
 */
export const GUIDED_BUILD_TOUR: TourDefinition = {
  id: 'guided-build',
  namespace: 'onboarding.guided',
  allowNavigation: true,
  steps: [
    {
      id: 'upload-media',
      target: 'media',
      sidebarTarget: true,
      titleKey: 'steps.upload-media.title',
      bodyKey: 'steps.upload-media.body',
      routeHint: '/media',
      // Advance the instant the owner has at least one asset in the library.
      isComplete: (ctx) => ctx.mediaCount > 0,
    },
    {
      id: 'create-design',
      target: 'designs',
      sidebarTarget: true,
      titleKey: 'steps.create-design.title',
      bodyKey: 'steps.create-design.body',
      routeHint: '/designs',
      isComplete: (ctx) => ctx.designCount > 0,
    },
    {
      id: 'build-composition',
      target: 'compositions',
      sidebarTarget: true,
      titleKey: 'steps.build-composition.title',
      bodyKey: 'steps.build-composition.body',
      routeHint: '/compositions',
      isComplete: (ctx) => ctx.compositionCount > 0,
    },
    {
      id: 'order-playlist',
      target: 'playlists',
      sidebarTarget: true,
      titleKey: 'steps.order-playlist.title',
      bodyKey: 'steps.order-playlist.body',
      routeHint: '/playlists',
      isComplete: (ctx) => ctx.playlistCount > 0,
    },
    {
      id: 'pair-screen',
      target: 'screens',
      sidebarTarget: true,
      titleKey: 'steps.pair-screen.title',
      bodyKey: 'steps.pair-screen.body',
      routeHint: '/screens',
      isComplete: (ctx) => ctx.screenCount > 0,
    },
  ],
};

/**
 * True iff every guided-build step `target` appears, in order, within
 * `NAV_TOUR_IDS` (the sidebar's top-to-bottom order) — i.e. the tour walks the
 * rail strictly downward (skipping ids is allowed; jumping back up is not).
 * Pure + exported so a unit test can assert it without re-deriving the rule.
 */
export function isGuidedBuildTourOrderValid(): boolean {
  let cursor = 0;
  for (const step of GUIDED_BUILD_TOUR.steps) {
    const found = NAV_TOUR_IDS.indexOf(step.target, cursor);
    if (found === -1) {
      if (!NAV_TOUR_IDS.includes(step.target)) continue;
      return false;
    }
    cursor = found + 1;
  }
  return true;
}

// Dev-time drift guard: fail loudly in development if a sidebar reorder breaks
// the "spotlight only moves down" contract. Stripped in production builds.
if (
  process.env.NODE_ENV !== 'production' &&
  !isGuidedBuildTourOrderValid()
) {
  // eslint-disable-next-line no-console
  console.error(
    '[guidedBuildTour] Step order is no longer a top-to-bottom subsequence ' +
      'of the sidebar nav order (NAV_TOUR_IDS). Reorder ' +
      'GUIDED_BUILD_TOUR.steps to match the sidebar.',
  );
}
