'use client';

import type { DragEvent, MouseEvent as ReactMouseEvent } from 'react';
import { Puzzle } from 'lucide-react';
import type { WidgetPlugin } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import { useDesignEngine } from './DesignerEngineContext';
import { useDesignerStore } from '@/stores/designerStore';
import {
  DRAG_MIME,
  addWidgetPluginAtClickPosition,
  toWidgetPluginDragData,
  type DragPayload,
} from './designer-utils';

interface PluginTileProps {
  plugin: WidgetPlugin;
}

/**
 * ADR 183 — a palette tile for an installed, ACTIVE org widget plugin. Unlike
 * the enum-keyed `WidgetTile`, it carries the concrete plugin's manifest bits
 * in the drag payload so a drop/click can place a data-driven WIDGET_PLUGIN
 * element (size + seeded config from the manifest). No third-party JS runs here.
 */
export function PluginTile({ plugin }: PluginTileProps): JSX.Element {
  const engine = useDesignEngine();

  const handleDragStart = (e: DragEvent<HTMLDivElement>): void => {
    const payload: DragPayload = {
      itemId: 'widget.plugin',
      plugin: toWidgetPluginDragData(plugin),
    };
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleClick = (e: ReactMouseEvent<HTMLDivElement>): void => {
    if (!engine) return;
    e.preventDefault();
    const { selectedIds } = useDesignerStore.getState();
    addWidgetPluginAtClickPosition(
      engine,
      toWidgetPluginDragData(plugin),
      selectedIds,
    );
  };

  return (
    <div
      draggable
      onDragStart={handleDragStart}
      onClick={handleClick}
      data-testid={`plugin-tile-${plugin.id}`}
      title={`${plugin.name} · v${plugin.version}`}
      className={cn(
        'group flex cursor-grab flex-col items-center gap-1 rounded-md border border-border bg-bg-tertiary p-3 text-text-secondary transition-colors',
        'hover:border-accent-primary hover:bg-bg-elevated hover:text-text-primary hover:shadow-sm',
        'active:cursor-grabbing',
      )}
    >
      <div className="text-text-primary group-hover:text-accent-primary">
        <Puzzle className="h-[1.375rem] w-[1.375rem]" />
      </div>
      <div className="w-full truncate text-center text-xs font-medium">
        {plugin.name}
      </div>
    </div>
  );
}
