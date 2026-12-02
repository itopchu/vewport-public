'use client';

import type { DragEvent, MouseEvent as ReactMouseEvent } from 'react';
import { cn } from '@/lib/utils';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import {
  DRAG_MIME,
  addElementAtClickPosition,
  type DragPayload,
  type ElementPanelItemId,
} from './designer-utils';

interface ElementPanelItemProps {
  itemId: ElementPanelItemId;
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
  description?: string;
}

export function ElementPanelItem({
  itemId,
  label,
  icon,
  disabled,
  description,
}: ElementPanelItemProps): JSX.Element {
  const engine = useDesignEngine();

  const handleDragStart = (e: DragEvent<HTMLDivElement>): void => {
    if (disabled) {
      e.preventDefault();
      return;
    }
    const payload: DragPayload = { itemId };
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  // Click-to-add: spawn the element relative to the currently-selected
  // element (with a small cascade offset) or, if nothing is selected,
  // centered on the canvas. Drag-and-drop is unaffected — a real drag
  // doesn't fire `click`, so this only triggers on a plain mouse click.
  const handleClick = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (disabled) return;
    if (!engine) return;
    e.preventDefault();
    const { selectedIds } = useDesignerStore.getState();
    addElementAtClickPosition(engine, itemId, selectedIds);
  };

  return (
    <div
      draggable={!disabled}
      onDragStart={handleDragStart}
      onClick={handleClick}
      data-testid={`element-panel-item-${itemId}`}
      title={description ?? label}
      className={cn(
        'group flex cursor-grab flex-col items-center gap-1 rounded-md border border-border bg-bg-tertiary p-3 text-text-secondary transition-colors',
        'hover:border-accent-primary hover:bg-bg-elevated hover:text-text-primary hover:shadow-sm',
        'active:cursor-grabbing',
        disabled && 'cursor-not-allowed opacity-40 hover:border-border hover:bg-bg-tertiary hover:text-text-secondary hover:shadow-none',
      )}
    >
      <div className="text-text-primary group-hover:text-accent-primary">
        {icon}
      </div>
      <div className="text-center text-xs font-medium">{label}</div>
    </div>
  );
}
