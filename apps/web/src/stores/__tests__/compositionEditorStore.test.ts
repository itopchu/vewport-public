import { beforeEach, describe, expect, it } from 'vitest';
import {
  CompositionStatus,
  type Composition,
  type PlacementContent,
} from '@vewport/shared-types';
import { useCompositionEditorStore } from '../compositionEditorStore';

function makeComposition(overrides: Partial<Composition> = {}): Composition {
  return {
    id: 'comp-1',
    organizationId: 'org-1',
    name: 'Test Composition',
    description: null,
    canvasW: 1920,
    canvasH: 1080,
    backgroundColor: null,
    placements: [],
    thumbnailUrl: null,
    status: CompositionStatus.DRAFT,
    currentVersion: 1,
    isAuto: false,
    createdById: null,
    lastEditedById: null,
    createdAt: '2026-05-31T00:00:00.000Z',
    updatedAt: '2026-05-31T00:00:00.000Z',
    ...overrides,
  };
}

const DESIGN: PlacementContent = { kind: 'design', designId: 'design-1' };

/** Convenience accessor for the live store state. */
function state() {
  return useCompositionEditorStore.getState();
}

describe('compositionEditorStore — undo/redo', () => {
  beforeEach(() => {
    state().reset();
  });

  it('starts with empty history', () => {
    expect(state().past).toEqual([]);
    expect(state().future).toEqual([]);
  });

  it('records an add and undoes/redoes it', () => {
    state().load(makeComposition());
    const id = state().addPlacement(DESIGN);
    expect(state().placements).toHaveLength(1);
    expect(state().past).toHaveLength(1);

    state().undo();
    expect(state().placements).toHaveLength(0);
    expect(state().future).toHaveLength(1);

    state().redo();
    expect(state().placements).toHaveLength(1);
    expect(state().placements[0]?.id).toBe(id);
    expect(state().future).toHaveLength(0);
  });

  it('restores the pre-edit dirty flag on undo', () => {
    state().load(makeComposition());
    expect(state().dirty).toBe(false);
    state().addPlacement(DESIGN);
    expect(state().dirty).toBe(true);
    state().undo();
    // Back to the freshly-loaded (clean) state.
    expect(state().dirty).toBe(false);
  });

  it('coalesces a continuous drag into a single undo entry', () => {
    state().load(makeComposition());
    const id = state().addPlacement(DESIGN);
    // A canvas drag begins with a select (which bounds the gesture), then
    // fires setTransform on every pointer-move.
    state().select(id);
    const base = state().placements.find((p) => p.id === id)!.transform;
    const historyBefore = state().past.length;

    for (let i = 1; i <= 6; i += 1) {
      state().setTransform(id, { ...base, x: base.x + i });
    }

    // The whole drag is one undo step, not six.
    expect(state().past.length).toBe(historyBefore + 1);
    expect(state().placements.find((p) => p.id === id)!.transform.x).toBe(
      base.x + 6,
    );

    state().undo();
    expect(state().placements.find((p) => p.id === id)!.transform.x).toBe(
      base.x,
    );
  });

  it('separates two drags bounded by a select into two undo entries', () => {
    state().load(makeComposition());
    const id = state().addPlacement(DESIGN);
    const base = state().placements.find((p) => p.id === id)!.transform;

    state().select(id);
    state().setTransform(id, { ...base, x: 50 });
    const afterFirst = state().past.length;

    // A new gesture: re-select resets coalescing.
    state().select(id);
    state().setTransform(id, { ...base, x: 120 });
    expect(state().past.length).toBe(afterFirst + 1);

    // First undo reverts the second drag, second undo reverts the first.
    state().undo();
    expect(state().placements.find((p) => p.id === id)!.transform.x).toBe(50);
    state().undo();
    expect(state().placements.find((p) => p.id === id)!.transform.x).toBe(
      base.x,
    );
  });

  it('folds a drag-and-drop (add + reposition) into one undo entry', () => {
    state().load(makeComposition());
    // The composition canvas onDrop path: addPlacement immediately followed
    // by a setTransform on the same id — should be a single undo step.
    const id = state().addPlacement(DESIGN);
    const t = state().placements.find((p) => p.id === id)!.transform;
    state().setTransform(id, { ...t, x: 10, y: 10 });

    expect(state().past).toHaveLength(1);
    state().undo();
    expect(state().placements).toHaveLength(0);
  });

  it('clears the redo stack when a new edit follows an undo', () => {
    state().load(makeComposition());
    state().addPlacement(DESIGN);
    state().undo();
    expect(state().future).toHaveLength(1);

    state().addPlacement(DESIGN);
    expect(state().future).toHaveLength(0);
  });

  it('undoes a remove', () => {
    state().load(makeComposition());
    const id = state().addPlacement(DESIGN);
    state().removePlacement(id);
    expect(state().placements).toHaveLength(0);
    state().undo();
    expect(state().placements).toHaveLength(1);
    expect(state().placements[0]?.id).toBe(id);
  });

  it('undoes a z-order change', () => {
    state().load(makeComposition());
    const a = state().addPlacement(DESIGN);
    const b = state().addPlacement(DESIGN);
    const zBefore = state().placements.find((p) => p.id === a)!.transform.zIndex;
    state().bringToFront(a);
    expect(
      state().placements.find((p) => p.id === a)!.transform.zIndex,
    ).not.toBe(zBefore);
    state().undo();
    expect(state().placements.find((p) => p.id === a)!.transform.zIndex).toBe(
      zBefore,
    );
    expect(b).not.toBe(a);
  });

  it('load clears any existing history', () => {
    state().load(makeComposition());
    state().addPlacement(DESIGN);
    expect(state().past.length).toBeGreaterThan(0);
    state().load(makeComposition({ id: 'comp-2' }));
    expect(state().past).toEqual([]);
    expect(state().future).toEqual([]);
  });

  it('is a no-op to undo or redo with empty stacks', () => {
    state().load(makeComposition());
    expect(() => state().undo()).not.toThrow();
    expect(() => state().redo()).not.toThrow();
    expect(state().placements).toHaveLength(0);
  });
});
