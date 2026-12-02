'use client';

import type { TourId } from '@/stores/uiStore';
import type { TourDefinition } from './types';
import { NAV_TOUR } from './navTour';
import { DESIGNER_TOUR } from './designerTour';
import { GUIDED_BUILD_TOUR } from './guidedBuildTour';
import { COMPOSITION_TOUR } from './compositionTour';
import { VIDEOWALL_TOUR } from './videoWallTour';

export type { TourBehaviourContext, TourDefinition, TourStep } from './types';
export { NAV_TOUR } from './navTour';
export { DESIGNER_TOUR } from './designerTour';
export { GUIDED_BUILD_TOUR } from './guidedBuildTour';
export { COMPOSITION_TOUR } from './compositionTour';
export { VIDEOWALL_TOUR } from './videoWallTour';

/** All registered tours keyed by id. */
export const TOURS: Record<TourId, TourDefinition> = {
  nav: NAV_TOUR,
  designer: DESIGNER_TOUR,
  'guided-build': GUIDED_BUILD_TOUR,
  composition: COMPOSITION_TOUR,
  'video-wall': VIDEOWALL_TOUR,
};

export function getTour(id: TourId): TourDefinition {
  return TOURS[id];
}
