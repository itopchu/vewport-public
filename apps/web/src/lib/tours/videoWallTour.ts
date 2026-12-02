'use client';

import type { TourDefinition } from './types';

/**
 * In-context sub-tour for the video-wall layout editor (SA-26). Launched
 * from the editor's Help affordance and auto-offered on the first visit —
 * mirrors {@link DESIGNER_TOUR}.
 *
 * Like the designer tour it does NOT navigate (`allowNavigation: false`) —
 * every step spotlights a real editor control via its `data-tour-id`.
 *
 * GOTCHA: the behaviour context the engine feeds each step exposes only
 * loaded-list counts plus a `designer` slice — there is NO video-wall-item
 * signal, so these steps DELIBERATELY omit `isComplete`. They are
 * Next-button-driven (the user clicks Next/Back to move); the engine's
 * edge-triggered auto-advance never fires for them because there is no
 * predicate to satisfy.
 *
 * Targets (added as `data-tour-id` on the real controls):
 *   videowall-layers      — left Layers panel (screens / zones / elements)
 *   videowall-canvas       — the canvas viewport (drag, position, zoom / pan)
 *   videowall-properties   — right Properties panel
 *   videowall-save         — the Save button in the toolbar
 *
 * Strings resolve under `onboarding.videoWall.steps.*`.
 */
export const VIDEOWALL_TOUR: TourDefinition = {
  id: 'video-wall',
  namespace: 'onboarding.videoWall',
  allowNavigation: false,
  steps: [
    {
      id: 'layers',
      target: 'videowall-layers',
      titleKey: 'steps.layers.title',
      bodyKey: 'steps.layers.body',
    },
    {
      id: 'canvas',
      target: 'videowall-canvas',
      titleKey: 'steps.canvas.title',
      bodyKey: 'steps.canvas.body',
    },
    {
      id: 'properties',
      target: 'videowall-properties',
      titleKey: 'steps.properties.title',
      bodyKey: 'steps.properties.body',
    },
    {
      id: 'save',
      target: 'videowall-save',
      titleKey: 'steps.save.title',
      bodyKey: 'steps.save.body',
    },
  ],
};
