'use client';

import { useEffect } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import { useDesignerStore } from '@/stores/designerStore';
import { readEngineId } from '@/components/designer/element-data';

export function useEngineStoreSync(engine: DesignEngine | null): void {
  useEffect(() => {
    if (!engine) return;

    const {
      setSelectedIds,
      setHistoryFlags,
      setZoom,
      setGridFlags,
      bumpCanvasVersion,
      bumpLayerTreeVersion,
      setElementCount,
      markDirty,
    } = useDesignerStore.getState();

    const syncElementCount = (): void => {
      setElementCount(engine.getLayerTree().length);
    };

    const syncSelection = (): void => {
      const objs = engine.getSelectedElements();
      const ids: string[] = [];
      for (const obj of objs) {
        const id = readEngineId(obj);
        if (id) ids.push(id);
      }
      setSelectedIds(ids);
    };

    const syncHistory = (): void => {
      setHistoryFlags({
        canUndo: engine.canUndo(),
        canRedo: engine.canRedo(),
      });
    };

    const syncZoom = (): void => {
      setZoom(engine.getZoom());
    };

    const syncGrid = (): void => {
      const state = engine.getGridState();
      setGridFlags({
        gridVisible: state.showGrid,
        snapEnabled: state.snapEnabled,
        smartSnapEnabled: state.smartSnapEnabled,
        rulersVisible: state.rulersVisible,
      });
    };

    const onSelection = (): void => {
      syncSelection();
    };
    const onHistory = (): void => {
      syncHistory();
    };
    const onZoom = (): void => {
      syncZoom();
    };
    const onLayers = (): void => {
      bumpLayerTreeVersion();
      syncElementCount();
      syncGrid();
    };
    const onGrid = (): void => {
      syncGrid();
    };
    const onCanvasModified = (): void => {
      bumpCanvasVersion();
      markDirty(true);
    };

    engine.on('selection:changed', onSelection);
    engine.on('history:changed', onHistory);
    engine.on('zoom:changed', onZoom);
    engine.on('layers:changed', onLayers);
    engine.on('grid:changed', onGrid);
    engine.on('canvas:modified', onCanvasModified);
    engine.on('object:added', onLayers);
    engine.on('object:removed', onLayers);

    // Initial sync.
    syncSelection();
    syncHistory();
    syncZoom();
    syncGrid();
    syncElementCount();

    return () => {
      engine.off('selection:changed', onSelection);
      engine.off('history:changed', onHistory);
      engine.off('zoom:changed', onZoom);
      engine.off('layers:changed', onLayers);
      engine.off('grid:changed', onGrid);
      engine.off('canvas:modified', onCanvasModified);
      engine.off('object:added', onLayers);
      engine.off('object:removed', onLayers);
    };
  }, [engine]);
}
