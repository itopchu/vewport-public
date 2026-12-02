import { describe, expect, it } from 'vitest';
import { DESIGNER_TOUR } from '../designerTour';
import { COMPOSITION_TOUR } from '../compositionTour';

/**
 * Guards the designer sub-tour against the "spotlight jumps right then back
 * left" bug: the editor lays out left Elements panel → centre canvas →
 * right Properties panel → Save in the toolbar, and the tour must walk that
 * same left-to-right order (mirroring the composition tour's spatial flow).
 */
describe('DESIGNER_TOUR ordering', () => {
  it('walks the editor left-to-right: elements → canvas → properties → save', () => {
    expect(DESIGNER_TOUR.steps.map((s) => s.id)).toEqual([
      'elements',
      'canvas',
      'properties',
      'save',
    ]);
  });

  it('spotlights the panels in the same spatial order via their targets', () => {
    expect(DESIGNER_TOUR.steps.map((s) => s.target)).toEqual([
      'designer-elements-panel',
      'designer-canvas',
      'designer-properties-panel',
      'designer-save',
    ]);
  });

  it('mirrors the composition tour flow (left panel → canvas → right panel → save)', () => {
    expect(COMPOSITION_TOUR.steps.map((s) => s.id)).toEqual([
      'library',
      'canvas',
      'properties',
      'save',
    ]);
  });
});
