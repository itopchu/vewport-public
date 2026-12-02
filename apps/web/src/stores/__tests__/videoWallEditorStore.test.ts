import { beforeEach, describe, expect, it } from 'vitest';
import type { VideoWall, VideoWallTile } from '@vewport/shared-types';
import { useVideoWallEditorStore } from '../videoWallEditorStore';

function makeVideoWall(overrides: Partial<VideoWall> = {}): VideoWall {
  return {
    id: 'wall-1',
    organizationId: 'org-1',
    name: 'Test Wall',
    virtualW: 1920,
    virtualH: 1080,
    zones: [],
    elements: [],
    tileCount: 0,
    thumbnailUrl: null,
    createdAt: '2026-05-31T00:00:00.000Z',
    updatedAt: '2026-05-31T00:00:00.000Z',
    createdById: null,
    lastEditedById: null,
    ...overrides,
  };
}

function makeTile(overrides: Partial<VideoWallTile> = {}): VideoWallTile {
  return {
    id: 'tile-1',
    videoWallId: 'wall-1',
    organizationId: 'org-1',
    name: 'Tile 1',
    slug: 'tile-1',
    aspectW: 16,
    aspectH: 9,
    resolutionW: 1920,
    resolutionH: 1080,
    orientation: 'landscape',
    viewport: { x: 0, y: 0, w: 1920, h: 1080 },
    physical: null,
    positionIndex: 0,
    status: 'pairing',
    enabled: true,
    lastSeenAt: null,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    ...overrides,
  };
}

function state() {
  return useVideoWallEditorStore.getState();
}

describe('videoWallEditorStore — undo/redo', () => {
  beforeEach(() => {
    state().reset();
  });

  it('starts with empty history', () => {
    expect(state().past).toEqual([]);
    expect(state().future).toEqual([]);
  });

  it('records an addZone and undoes/redoes it', () => {
    state().setVideoWall(makeVideoWall());
    const id = state().addZone();
    expect(state().layout?.zones).toHaveLength(1);
    expect(state().past).toHaveLength(1);

    state().undo();
    expect(state().layout?.zones).toHaveLength(0);
    expect(state().future).toHaveLength(1);

    state().redo();
    expect(state().layout?.zones).toHaveLength(1);
    expect(state().layout?.zones[0]?.id).toBe(id);
  });

  it('restores the pre-edit dirty flag on undo', () => {
    state().setVideoWall(makeVideoWall());
    expect(state().dirty).toBe(false);
    state().addZone();
    expect(state().dirty).toBe(true);
    state().undo();
    expect(state().dirty).toBe(false);
  });

  it('coalesces a continuous zone drag into a single undo entry', () => {
    state().setVideoWall(makeVideoWall());
    const id = state().addZone();
    // A drag begins with a select, then fires setRect on every pointer-move.
    state().select('zone', id);
    const base = state().layout!.zones.find((z) => z.id === id)!.rect;
    const before = state().past.length;

    for (let i = 1; i <= 6; i += 1) {
      state().setRect('zone', id, { x: i, y: i, w: 200, h: 200 });
    }

    expect(state().past.length).toBe(before + 1);
    state().undo();
    expect(state().layout!.zones.find((z) => z.id === id)!.rect).toEqual(base);
  });

  it('separates two drags bounded by a select into two undo entries', () => {
    state().setVideoWall(makeVideoWall());
    const id = state().addZone();

    state().select('zone', id);
    state().setRect('zone', id, { x: 10, y: 10, w: 100, h: 100 });
    const afterFirst = state().past.length;

    state().select('zone', id);
    state().setRect('zone', id, { x: 80, y: 80, w: 100, h: 100 });
    expect(state().past.length).toBe(afterFirst + 1);

    state().undo();
    expect(state().layout!.zones.find((z) => z.id === id)!.rect.x).toBe(10);
  });

  it('undoes a reorder', () => {
    state().setVideoWall(makeVideoWall());
    const a = state().addZone();
    const b = state().addZone();
    // a is first, b is second (on top). Send b down.
    state().reorderItem('zone', b, 'down');
    expect(state().layout!.zones[0]?.id).toBe(b);
    state().undo();
    expect(state().layout!.zones[0]?.id).toBe(a);
  });

  it('clears the redo stack when a new edit follows an undo', () => {
    state().setVideoWall(makeVideoWall());
    state().addZone();
    state().undo();
    expect(state().future).toHaveLength(1);
    state().addZone();
    expect(state().future).toHaveLength(0);
  });

  it('setVideoWall clears any existing history', () => {
    state().setVideoWall(makeVideoWall());
    state().addZone();
    expect(state().past.length).toBeGreaterThan(0);
    state().setVideoWall(makeVideoWall({ id: 'wall-2' }));
    expect(state().past).toEqual([]);
    expect(state().future).toEqual([]);
  });

  it('is a no-op to undo or redo with empty stacks', () => {
    state().setVideoWall(makeVideoWall());
    expect(() => state().undo()).not.toThrow();
    expect(() => state().redo()).not.toThrow();
    expect(state().layout?.zones).toHaveLength(0);
  });
});

describe('videoWallEditorStore — content windows are purely spatial (no per-tile scoping)', () => {
  beforeEach(() => {
    state().reset();
  });

  it('seeds a new content window inside the selected tile viewport (placement only, never scoped)', () => {
    state().setVideoWall(makeVideoWall());
    state().setTiles([
      makeTile({
        id: 'tile-R',
        viewport: { x: 1920, y: 0, w: 1920, h: 1080 },
      }),
    ]);
    state().select('tile', 'tile-R');

    const id = state().addZone();
    const zone = state().layout!.zones.find((z) => z.id === id)!;

    // Seeded inside the selected tile's viewport (x in [1920, 3840)) so it lands
    // where the operator is looking — but it carries NO per-tile scoping.
    expect(zone.rect.x).toBeGreaterThanOrEqual(1920);
    expect(zone.rect.x).toBeLessThan(3840);
    expect(zone).not.toHaveProperty('screenId');
  });

  it('places a new content window on the full canvas when no tile is selected, unscoped', () => {
    state().setVideoWall(makeVideoWall());

    const id = state().addZone();
    const zone = state().layout!.zones.find((z) => z.id === id)!;

    expect(zone).not.toHaveProperty('screenId');
    expect(zone.playlistId).toBeNull();
  });
});

describe('videoWallEditorStore — native tiles slice (full fork)', () => {
  beforeEach(() => {
    state().reset();
    state().setVideoWall(makeVideoWall());
  });

  it('addTile registers the server row, selects it, and is undoable without marking it dirty', () => {
    state().addTile(makeTile());

    expect(state().tiles['tile-1']?.name).toBe('Tile 1');
    expect(state().selection).toEqual({ kind: 'tile', id: 'tile-1' });
    // A fresh POST response equals the server row — nothing to PATCH yet.
    expect(state().dirtyTileIds.size).toBe(0);
    expect(state().past).toHaveLength(1);

    state().undo();
    expect(state().tiles['tile-1']).toBeUndefined();
    state().redo();
    expect(state().tiles['tile-1']?.id).toBe('tile-1');
  });

  it('setRect("tile") patches the viewport, marks the tile + wall dirty, and coalesces a drag into one undo entry', () => {
    state().setTiles([makeTile()]);
    state().select('tile', 'tile-1');
    const base = state().tiles['tile-1']!.viewport;
    const before = state().past.length;

    for (let i = 1; i <= 6; i += 1) {
      state().setRect('tile', 'tile-1', { x: i, y: i, w: 1920, h: 1080 });
    }

    expect(state().past.length).toBe(before + 1);
    expect(state().tiles['tile-1']!.viewport.x).toBe(6);
    expect(state().dirtyTileIds.has('tile-1')).toBe(true);
    expect(state().dirty).toBe(true);

    // Undo restores BOTH the geometry and the per-tile dirty tracking.
    state().undo();
    expect(state().tiles['tile-1']!.viewport).toEqual(base);
    expect(state().dirtyTileIds.has('tile-1')).toBe(false);
  });

  it('an aspect patch re-derives viewport.h from the kept width', () => {
    state().setTiles([
      makeTile({ viewport: { x: 0, y: 0, w: 1600, h: 900 } }),
    ]);

    state().patchTile('tile-1', { aspectW: 9, aspectH: 16 });

    const tile = state().tiles['tile-1']!;
    expect(tile.aspectW).toBe(9);
    expect(tile.aspectH).toBe(16);
    expect(tile.viewport.w).toBe(1600);
    expect(tile.viewport.h).toBe(Math.round((1600 * 16) / 9));
    expect(state().dirtyTileIds.has('tile-1')).toBe(true);
  });

  it('removeTile drops the row + its dirty flag + its selection; undo restores all three', () => {
    state().setTiles([makeTile()]);
    state().select('tile', 'tile-1');
    state().patchTile('tile-1', { name: 'Renamed' });
    expect(state().dirtyTileIds.has('tile-1')).toBe(true);

    state().removeTile('tile-1');
    expect(state().tiles['tile-1']).toBeUndefined();
    expect(state().dirtyTileIds.size).toBe(0);
    expect(state().selection).toBeNull();

    state().undo();
    expect(state().tiles['tile-1']?.name).toBe('Renamed');
    expect(state().dirtyTileIds.has('tile-1')).toBe(true);
  });

  it('removeSelected with a tile selection removes only the local working copy', () => {
    state().setTiles([makeTile()]);
    state().select('tile', 'tile-1');

    state().removeSelected();

    expect(state().tiles['tile-1']).toBeUndefined();
    expect(state().selection).toBeNull();
    // The wall itself did not change — tile removal is not part of the
    // wholesale wall PATCH.
    expect(state().layout?.zones).toHaveLength(0);
  });

  it('reorderItem("tile") renumbers positionIndex, marks the renumbered tiles dirty, and undoes', () => {
    state().setTiles([
      makeTile({ id: 'tile-a', positionIndex: 0 }),
      makeTile({ id: 'tile-b', positionIndex: 1 }),
    ]);

    state().reorderItem('tile', 'tile-a', 'up');

    expect(state().tiles['tile-a']!.positionIndex).toBe(1);
    expect(state().tiles['tile-b']!.positionIndex).toBe(0);
    expect(state().dirtyTileIds.has('tile-a')).toBe(true);
    expect(state().dirtyTileIds.has('tile-b')).toBe(true);

    state().undo();
    expect(state().tiles['tile-a']!.positionIndex).toBe(0);
    expect(state().tiles['tile-b']!.positionIndex).toBe(1);
    expect(state().dirtyTileIds.size).toBe(0);
  });

  it('bringToFront/sendToBack("tile") move a tile to the ends of the position order', () => {
    state().setTiles([
      makeTile({ id: 'tile-a', positionIndex: 0 }),
      makeTile({ id: 'tile-b', positionIndex: 1 }),
      makeTile({ id: 'tile-c', positionIndex: 2 }),
    ]);

    state().bringToFront('tile', 'tile-a');
    expect(state().tiles['tile-a']!.positionIndex).toBe(2);
    expect(state().tiles['tile-b']!.positionIndex).toBe(0);
    expect(state().tiles['tile-c']!.positionIndex).toBe(1);

    state().sendToBack('tile', 'tile-a');
    expect(state().tiles['tile-a']!.positionIndex).toBe(0);
    expect(state().tiles['tile-b']!.positionIndex).toBe(1);
    expect(state().tiles['tile-c']!.positionIndex).toBe(2);
  });

  it('markTilesSaved installs the server rows and clears their dirty flags', () => {
    state().setTiles([makeTile()]);
    state().patchTile('tile-1', { name: 'Local edit' });
    expect(state().dirtyTileIds.has('tile-1')).toBe(true);

    state().markTilesSaved([
      makeTile({ name: 'Server truth', updatedAt: '2026-07-02T00:00:00.000Z' }),
    ]);

    expect(state().tiles['tile-1']!.name).toBe('Server truth');
    expect(state().dirtyTileIds.size).toBe(0);
  });

  it('setTiles reseeds the working copies and clears all dirty tracking', () => {
    state().setTiles([makeTile()]);
    state().patchTile('tile-1', { name: 'Dirty' });

    state().setTiles([makeTile({ id: 'tile-2', name: 'Fresh' })]);

    expect(state().tiles['tile-1']).toBeUndefined();
    expect(state().tiles['tile-2']?.name).toBe('Fresh');
    expect(state().dirtyTileIds.size).toBe(0);
  });
});

describe('videoWallEditorStore — applyGrid re-tiles TILES onto an even grid', () => {
  beforeEach(() => {
    state().reset();
    state().setVideoWall(makeVideoWall());
  });

  it('assigns grid cells to tiles in positionIndex order and marks them dirty', () => {
    state().setTiles([
      makeTile({ id: 'tile-a', positionIndex: 0, viewport: { x: 5, y: 5, w: 10, h: 10 } }),
      makeTile({ id: 'tile-b', positionIndex: 1, viewport: { x: 50, y: 50, w: 10, h: 10 } }),
    ]);

    state().applyGrid(1, 2);

    expect(state().tiles['tile-a']!.viewport).toEqual({ x: 0, y: 0, w: 960, h: 1080 });
    expect(state().tiles['tile-b']!.viewport).toEqual({ x: 960, y: 0, w: 960, h: 1080 });
    expect(state().dirtyTileIds.has('tile-a')).toBe(true);
    expect(state().dirtyTileIds.has('tile-b')).toBe(true);
    expect(state().dirty).toBe(true);

    // One discrete undo step restores both viewports + dirty tracking.
    state().undo();
    expect(state().tiles['tile-a']!.viewport).toEqual({ x: 5, y: 5, w: 10, h: 10 });
    expect(state().dirtyTileIds.size).toBe(0);
  });

  it('leaves tiles beyond the cell count untouched (they keep their viewport)', () => {
    state().setTiles([
      makeTile({ id: 'tile-a', positionIndex: 0 }),
      makeTile({ id: 'tile-b', positionIndex: 1, viewport: { x: 7, y: 7, w: 9, h: 9 } }),
    ]);

    state().applyGrid(1, 1);

    expect(state().tiles['tile-a']!.viewport).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
    expect(state().tiles['tile-b']!.viewport).toEqual({ x: 7, y: 7, w: 9, h: 9 });
    expect(state().dirtyTileIds.has('tile-b')).toBe(false);
  });

  it('is a history no-op when nothing actually moves (no tiles, or already gridded)', () => {
    const before = state().past.length;
    state().applyGrid(2, 2);
    expect(state().past.length).toBe(before);
    expect(state().dirty).toBe(false);

    // A tile already exactly on its cell also records nothing.
    state().setTiles([makeTile({ viewport: { x: 0, y: 0, w: 1920, h: 1080 } })]);
    state().applyGrid(1, 1);
    expect(state().past.length).toBe(before);
    expect(state().dirtyTileIds.size).toBe(0);
  });
});

describe('videoWallEditorStore — applyTileStatus (F2 live presence, non-dirtying)', () => {
  beforeEach(() => {
    state().reset();
    state().setVideoWall(makeVideoWall());
  });

  it('patches status + lastSeenAt without marking the tile or the editor dirty', () => {
    state().setTiles([makeTile({ status: 'pairing', lastSeenAt: null })]);

    state().applyTileStatus('tile-1', 'online', '2026-07-04T12:00:00.000Z');

    const tile = state().tiles['tile-1']!;
    expect(tile.status).toBe('online');
    expect(tile.lastSeenAt).toBe('2026-07-04T12:00:00.000Z');
    // Server truth, NOT an edit — no unsaved-changes state may appear.
    expect(state().dirty).toBe(false);
    expect(state().dirtyTileIds.size).toBe(0);
  });

  it('records no undo history (a presence flip must not become an undo step)', () => {
    state().setTiles([makeTile({ status: 'pairing' })]);
    const before = state().past.length;

    state().applyTileStatus('tile-1', 'online', '2026-07-04T12:00:00.000Z');

    expect(state().past.length).toBe(before);
  });

  it('preserves an in-flight local edit (only status/lastSeenAt change)', () => {
    state().setTiles([makeTile({ status: 'pairing' })]);
    state().patchTile('tile-1', { name: 'Renamed locally' });

    state().applyTileStatus('tile-1', 'offline', '2026-07-04T12:00:00.000Z');

    const tile = state().tiles['tile-1']!;
    expect(tile.name).toBe('Renamed locally');
    expect(tile.status).toBe('offline');
    // The pre-existing edit's dirty flag survives untouched.
    expect(state().dirtyTileIds.has('tile-1')).toBe(true);
    expect(state().dirty).toBe(true);
  });

  it('no-ops for a tile this editor is not holding', () => {
    state().setTiles([makeTile()]);
    const before = state().tiles;

    state().applyTileStatus('tile-elsewhere', 'online', null);

    expect(state().tiles).toBe(before);
    expect(state().dirty).toBe(false);
  });

  it('no-ops (referentially) when the status and lastSeenAt are unchanged', () => {
    state().setTiles([
      makeTile({ status: 'online', lastSeenAt: '2026-07-04T12:00:00.000Z' }),
    ]);
    const before = state().tiles;

    state().applyTileStatus('tile-1', 'online', '2026-07-04T12:00:00.000Z');

    expect(state().tiles).toBe(before);
  });
});
