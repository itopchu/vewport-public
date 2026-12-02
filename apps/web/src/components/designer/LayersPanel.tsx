'use client';

import { useCallback, useMemo, useState } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { Layers } from 'lucide-react';
import type { LayerNode } from '@vewport/shared-types';
import { useDesignerStore } from '@/stores/designerStore';
import { useDesignEngine } from './DesignerEngineContext';
import { LayerRow } from './LayerRow';

export function LayersPanel(): JSX.Element {
  const engine = useDesignEngine();
  const layerTreeVersion = useDesignerStore((s) => s.layerTreeVersion);
  const selectedIds = useDesignerStore((s) => s.selectedIds);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  // Folded group ids (default: every group expanded).
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const toggleExpand = useCallback((id: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Row click. Plain click replaces the selection; a modifier key
  // (Ctrl/Cmd/Shift) toggles the clicked id in/out of the current
  // multi-selection — mirroring shift-click on the canvas, so an
  // operator can build a 2+ selection here and then Ctrl+G to group.
  const handleSelect = useCallback(
    (id: string, additive: boolean): void => {
      if (!engine) return;
      if (!additive) {
        engine.selectElement(id);
        return;
      }
      const next = selectedSet.has(id)
        ? selectedIds.filter((x) => x !== id)
        : [...selectedIds, id];
      if (next.length === 0) engine.deselectAll();
      else if (next.length === 1) engine.selectElement(next[0]!);
      else engine.selectElements(next);
    },
    [engine, selectedIds, selectedSet],
  );

  const layers: LayerNode[] = useMemo(() => {
    if (!engine) return [];
    return engine.getLayerTree();
    // layerTreeVersion is the invalidation signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, layerTreeVersion]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Only top-level rows participate in drag-reorder.
  const ids = layers.map((l) => l.id);

  // Depth-first flatten honouring the collapsed set so groups fold.
  const flat = useMemo(() => {
    const out: Array<{ node: LayerNode; depth: number }> = [];
    const walk = (nodes: LayerNode[], depth: number): void => {
      for (const node of nodes) {
        out.push({ node, depth });
        const kids = node.children;
        if (kids && kids.length > 0 && !collapsed.has(node.id)) {
          walk(kids, depth + 1);
        }
      }
    };
    walk(layers, 0);
    return out;
  }, [layers, collapsed]);

  const handleDragEnd = (event: DragEndEvent): void => {
    if (!engine) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex < 0 || newIndex < 0) return;
    const nextOrder = arrayMove(ids, oldIndex, newIndex);
    engine.reorderLayers(nextOrder);
  };

  if (!engine) {
    return (
      <div className="p-3 text-center text-xs text-text-tertiary">
        Loading…
      </div>
    );
  }

  if (layers.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-text-tertiary">
        <Layers className="h-6 w-6" />
        <p className="text-xs">No layers yet. Drag an element from the left panel.</p>
      </div>
    );
  }

  return (
    <div className="py-2">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <div className="divide-y divide-border/40">
          {flat.map(({ node, depth }) => {
            const hasChildren = !!node.children && node.children.length > 0;
            return (
              <LayerRow
                key={node.id}
                layer={node}
                engine={engine}
                selected={selectedSet.has(node.id)}
                depth={depth}
                draggable={depth === 0}
                hasChildren={hasChildren}
                expanded={hasChildren && !collapsed.has(node.id)}
                onToggleExpand={() => toggleExpand(node.id)}
                onSelect={handleSelect}
              />
            );
          })}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
