import { beforeEach, describe, expect, it } from 'vitest';
import { useDesignerStore } from '../designerStore';

function getState() {
  return useDesignerStore.getState();
}

function reset(): void {
  useDesignerStore.getState().resetForNewDesign(null);
}

describe('designerStore', () => {
  beforeEach(() => reset());

  it('has sane defaults', () => {
    const s = getState();
    expect(s.selectedIds).toEqual([]);
    expect(s.canUndo).toBe(false);
    expect(s.canRedo).toBe(false);
    expect(s.zoom).toBe(1);
    expect(s.rightPanelTab).toBe('properties');
    expect(s.activeTool).toBe('select');
    expect(s.activeShapeKind).toBe('rectangle');
  });

  it('setActiveTool updates tool', () => {
    useDesignerStore.getState().setActiveTool('shape');
    expect(getState().activeTool).toBe('shape');
  });

  it('setSelectedIds replaces selection', () => {
    useDesignerStore.getState().setSelectedIds(['a', 'b']);
    expect(getState().selectedIds).toEqual(['a', 'b']);
  });

  it('setSelectedIds is a no-op when identical', () => {
    useDesignerStore.getState().setSelectedIds(['a']);
    const ref1 = getState().selectedIds;
    useDesignerStore.getState().setSelectedIds(['a']);
    const ref2 = getState().selectedIds;
    expect(ref1).toBe(ref2);
  });

  it('toggleLeftPanel flips state', () => {
    expect(getState().leftPanelCollapsed).toBe(false);
    useDesignerStore.getState().toggleLeftPanel();
    expect(getState().leftPanelCollapsed).toBe(true);
  });

  it('setHistoryFlags updates both', () => {
    useDesignerStore.getState().setHistoryFlags({ canUndo: true, canRedo: true });
    expect(getState().canUndo).toBe(true);
    expect(getState().canRedo).toBe(true);
  });

  it('defaults smart snap on, grid snap off', () => {
    expect(getState().smartSnapEnabled).toBe(true);
    expect(getState().snapEnabled).toBe(false);
  });

  it('setGridFlags updates all four', () => {
    useDesignerStore.getState().setGridFlags({
      gridVisible: true,
      snapEnabled: true,
      smartSnapEnabled: false,
      rulersVisible: false,
    });
    expect(getState().gridVisible).toBe(true);
    expect(getState().snapEnabled).toBe(true);
    expect(getState().smartSnapEnabled).toBe(false);
    expect(getState().rulersVisible).toBe(false);
  });

  it('bumpCanvasVersion increments', () => {
    const v0 = getState().canvasVersion;
    useDesignerStore.getState().bumpCanvasVersion();
    useDesignerStore.getState().bumpCanvasVersion();
    expect(getState().canvasVersion).toBe(v0 + 2);
  });

  it('bumpLayerTreeVersion increments', () => {
    const v0 = getState().layerTreeVersion;
    useDesignerStore.getState().bumpLayerTreeVersion();
    expect(getState().layerTreeVersion).toBe(v0 + 1);
  });

  it('bumpVersionsRefresh increments the token from a zero default', () => {
    expect(getState().versionsRefreshToken).toBe(0);
    useDesignerStore.getState().bumpVersionsRefresh();
    useDesignerStore.getState().bumpVersionsRefresh();
    expect(getState().versionsRefreshToken).toBe(2);
  });

  it('bumpCanvasVersion does not touch versionsRefreshToken', () => {
    useDesignerStore.getState().bumpCanvasVersion();
    expect(getState().versionsRefreshToken).toBe(0);
  });

  it('setClipboard copies ids', () => {
    const source = ['x', 'y'];
    useDesignerStore.getState().setClipboard(source);
    source.push('z');
    expect(getState().clipboard).toEqual(['x', 'y']);
  });

  it('markDirty toggles dirty flag', () => {
    expect(getState().isDirty).toBe(false);
    useDesignerStore.getState().markDirty(true);
    expect(getState().isDirty).toBe(true);
    useDesignerStore.getState().markDirty(false);
    expect(getState().isDirty).toBe(false);
  });

  it('resetForNewDesign resets state and sets id', () => {
    useDesignerStore.getState().setSelectedIds(['x']);
    useDesignerStore.getState().markDirty(true);
    useDesignerStore.getState().resetForNewDesign('design-42');
    expect(getState().selectedIds).toEqual([]);
    expect(getState().isDirty).toBe(false);
    expect(getState().designId).toBe('design-42');
  });
});
