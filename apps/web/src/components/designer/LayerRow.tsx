'use client';

import { useEffect, useRef, useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Eye,
  EyeOff,
  Lock,
  Unlock,
  GripVertical,
  ChevronRight,
  ChevronDown,
  Trash2,
} from 'lucide-react';
import type { DesignEngine } from '@vewport/design-engine';
import type { LayerNode } from '@vewport/shared-types';
import { ElementType } from '@vewport/shared-types';
import { useDesignerStore } from '@/stores/designerStore';
import { cn } from '@/lib/utils';

/**
 * Recursive child-count for a layer subtree. Used by the per-row
 * delete to decide whether to confirm before nuking a populated
 * group — single-child groups go straight through (the user almost
 * certainly knows what's in there), 2+ child groups prompt.
 */
function countDescendants(node: LayerNode): number {
  const kids = node.children ?? [];
  let total = kids.length;
  for (const k of kids) total += countDescendants(k);
  return total;
}

interface LayerRowProps {
  layer: LayerNode;
  engine: DesignEngine;
  selected: boolean;
  /** Nesting depth (0 = top level). Children of a group are indented. */
  depth?: number;
  /** Only top-level rows participate in drag-reorder. */
  draggable?: boolean;
  /** True for a group with children — renders the fold chevron. */
  hasChildren?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
  /**
   * Row click. `additive` is true when a modifier key (Ctrl/Cmd/Shift)
   * was held — the panel then toggles this id in/out of the multi-
   * selection instead of replacing it.
   */
  onSelect: (id: string, additive: boolean) => void;
}

export function LayerRow({
  layer,
  engine,
  selected,
  depth = 0,
  draggable = true,
  hasChildren = false,
  expanded = false,
  onToggleExpand,
  onSelect,
}: LayerRowProps): JSX.Element {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: layer.id, disabled: !draggable });

  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(layer.name);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const renamingLayerId = useDesignerStore((s) => s.renamingLayerId);
  const setRenamingLayerId = useDesignerStore((s) => s.setRenamingLayerId);

  // External rename trigger (F2 shortcut, canvas context menu): when the
  // store's `renamingLayerId` matches this row, enter rename mode.
  useEffect(() => {
    if (renamingLayerId === layer.id && !renaming) {
      setRenameValue(layer.name);
      setRenaming(true);
    }
  }, [renamingLayerId, layer.id, layer.name, renaming]);

  useEffect(() => {
    if (renaming && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [renaming]);

  const exitRenameMode = (): void => {
    setRenaming(false);
    if (renamingLayerId === layer.id) setRenamingLayerId(null);
  };

  const commitRename = (): void => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== layer.name) {
      engine.setLayerName(layer.id, trimmed);
    } else {
      setRenameValue(layer.name);
    }
    exitRenameMode();
  };

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  } as const;

  return (
    <div
      ref={setNodeRef}
      style={{ ...style, paddingLeft: `${0.5 + depth * 0.9}rem` }}
      data-testid={`layer-row-${layer.id}`}
      onClick={(e) =>
        onSelect(layer.id, e.metaKey || e.ctrlKey || e.shiftKey)
      }
      className={cn(
        'group flex items-center gap-1 border-l-2 border-transparent py-1.5 pr-2 text-xs',
        'cursor-pointer hover:bg-bg-tertiary',
        selected && 'border-accent-primary bg-accent-primary-muted text-text-primary',
        isDragging && 'opacity-50',
      )}
    >
      {hasChildren ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand?.();
          }}
          className="rounded p-0.5 text-text-tertiary hover:text-text-primary"
          aria-label={expanded ? 'Collapse group' : 'Expand group'}
          title={expanded ? 'Collapse group' : 'Expand group'}
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
      ) : (
        <span className="w-[1.125rem] shrink-0" aria-hidden="true" />
      )}

      {draggable ? (
        <button
          type="button"
          {...attributes}
          {...listeners}
          onClick={(e) => e.stopPropagation()}
          className="cursor-grab rounded p-0.5 text-text-tertiary opacity-0 hover:text-text-primary group-hover:opacity-100"
          aria-label="Drag to reorder"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      ) : (
        <span className="w-[1.375rem] shrink-0" aria-hidden="true" />
      )}

      <span className="shrink-0 rounded bg-bg-tertiary px-1 text-2xs uppercase text-text-secondary">
        {typeLabel(layer.type)}
      </span>

      {renaming ? (
        <input
          ref={inputRef}
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onBlur={commitRename}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename();
            else if (e.key === 'Escape') {
              setRenameValue(layer.name);
              exitRenameMode();
            }
          }}
          className="h-5 flex-1 rounded border border-border bg-bg-tertiary px-1 text-xs text-text-primary"
        />
      ) : (
        <span
          className="block flex-1 truncate text-text-secondary group-hover:text-text-primary"
          onDoubleClick={(e) => {
            e.stopPropagation();
            setRenameValue(layer.name);
            setRenaming(true);
          }}
        >
          {layer.name}
        </span>
      )}

      <button
        type="button"
        title={layer.visible ? 'Hide layer' : 'Show layer'}
        aria-label={layer.visible ? 'Hide layer' : 'Show layer'}
        onClick={(e) => {
          e.stopPropagation();
          engine.setLayerVisibility(layer.id, !layer.visible);
        }}
        className="rounded p-1 text-text-tertiary hover:text-text-primary"
      >
        {layer.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
      </button>
      <button
        type="button"
        title={layer.locked ? 'Unlock layer' : 'Lock layer'}
        aria-label={layer.locked ? 'Unlock layer' : 'Lock layer'}
        onClick={(e) => {
          e.stopPropagation();
          engine.setLayerLock(layer.id, !layer.locked);
        }}
        className="rounded p-1 text-text-tertiary hover:text-text-primary"
      >
        {layer.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
      </button>
      <button
        type="button"
        title="Delete layer"
        aria-label="Delete layer"
        data-testid={`layer-row-delete-${layer.id}`}
        onClick={(e) => {
          e.stopPropagation();
          const childCount = countDescendants(layer);
          if (childCount > 1) {
            const ok =
              typeof window === 'undefined' ||
              window.confirm(
                `Delete "${layer.name}" and its ${childCount} child layers? This can't be undone from here.`,
              );
            if (!ok) return;
          }
          engine.removeElement(layer.id);
        }}
        // Hidden until the row is hovered/focused to keep the rail
        // tidy when the operator is just scanning the layer list.
        className={cn(
          'rounded p-1 text-text-tertiary opacity-0 transition-opacity',
          'hover:bg-bg-elevated hover:text-status-error',
          'focus:opacity-100 focus-visible:opacity-100',
          'group-hover:opacity-100',
        )}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function typeLabel(type: ElementType): string {
  switch (type) {
    case ElementType.TEXT:
      return 'TXT';
    case ElementType.IMAGE:
      return 'IMG';
    case ElementType.VIDEO:
      return 'VID';
    case ElementType.SHAPE:
      return 'SHP';
    case ElementType.GROUP:
      return 'GRP';
    default:
      return 'WID';
  }
}
