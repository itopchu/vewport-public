'use client';

import type { TourDefinition } from './types';

/**
 * In-context sub-tour for the design canvas (item 8). Launched from the
 * designer Help affordance and auto-offered on the first designer visit.
 *
 * Unlike the nav tour it does NOT navigate (`allowNavigation: false`) —
 * every step spotlights a real designer control via its `data-tour-id`.
 * The behaviour predicates read the designer slice of the behaviour
 * context (element count, selection) so the "add an element" and
 * "properties panel" steps advance the moment the user actually does it.
 *
 * Step order walks the editor LEFT-TO-RIGHT — left Elements panel, centre
 * canvas, right Properties panel, then Save in the toolbar — mirroring
 * {@link COMPOSITION_TOUR}'s library → canvas → properties → save spatial
 * flow, so the spotlight never jumps right then back left.
 *
 * Targets (added as `data-tour-id` on the real controls):
 *   designer-elements-panel  — left Elements panel (add text / shape / media)
 *   designer-canvas          — the canvas viewport (zoom / pan)
 *   designer-properties-panel — right Properties panel
 *   designer-save            — the Save button in the toolbar
 *
 * Strings resolve under `onboarding.designer.steps.*`.
 */
export const DESIGNER_TOUR: TourDefinition = {
  id: 'designer',
  namespace: 'onboarding.designer',
  allowNavigation: false,
  steps: [
    {
      id: 'elements',
      target: 'designer-elements-panel',
      titleKey: 'steps.elements.title',
      bodyKey: 'steps.elements.body',
      // Advance once the canvas has at least one element.
      isComplete: (ctx) => (ctx.designer?.elementCount ?? 0) > 0,
    },
    {
      id: 'canvas',
      target: 'designer-canvas',
      titleKey: 'steps.canvas.title',
      bodyKey: 'steps.canvas.body',
    },
    {
      id: 'properties',
      target: 'designer-properties-panel',
      titleKey: 'steps.properties.title',
      bodyKey: 'steps.properties.body',
      // Advance once something is selected (the panel populates). Safe this
      // late in the order: the engine's auto-advance is EDGE-triggered with
      // a baseline capture, so a selection that already existed on step
      // entry never skips the step.
      isComplete: (ctx) => ctx.designer?.hasSelection === true,
    },
    {
      id: 'save',
      target: 'designer-save',
      titleKey: 'steps.save.title',
      bodyKey: 'steps.save.body',
    },
  ],
};
