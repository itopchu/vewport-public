'use client';

import type { TourDefinition } from './types';

/**
 * In-context sub-tour for the composition canvas (SA-23). Launched from the
 * composition editor's Help affordance and auto-offered on the first
 * composition-editor visit — mirrors {@link DESIGNER_TOUR}.
 *
 * Like the designer tour it does NOT navigate (`allowNavigation: false`) —
 * every step spotlights a real editor control via its `data-tour-id`.
 *
 * GOTCHA: the behaviour context the engine feeds each step exposes only
 * loaded-list counts plus a `designer` slice — there is NO composition-
 * placement signal, so these steps DELIBERATELY omit `isComplete`. They are
 * Next-button-driven (the user clicks Next/Back to move); the engine's
 * edge-triggered auto-advance never fires for them because there is no
 * predicate to satisfy.
 *
 * Targets (added as `data-tour-id` on the real controls):
 *   composition-library    — left Library panel (drag designs / media / widgets)
 *   composition-canvas      — the canvas viewport (arrange + zoom / pan)
 *   composition-properties  — right Properties panel
 *   composer-save           — the Save button in the toolbar
 *
 * Strings resolve under `onboarding.composition.steps.*`.
 */
export const COMPOSITION_TOUR: TourDefinition = {
  id: 'composition',
  namespace: 'onboarding.composition',
  allowNavigation: false,
  steps: [
    {
      id: 'library',
      target: 'composition-library',
      titleKey: 'steps.library.title',
      bodyKey: 'steps.library.body',
    },
    {
      id: 'canvas',
      target: 'composition-canvas',
      titleKey: 'steps.canvas.title',
      bodyKey: 'steps.canvas.body',
    },
    {
      id: 'properties',
      target: 'composition-properties',
      titleKey: 'steps.properties.title',
      bodyKey: 'steps.properties.body',
    },
    {
      id: 'save',
      target: 'composer-save',
      titleKey: 'steps.save.title',
      bodyKey: 'steps.save.body',
    },
  ],
};
