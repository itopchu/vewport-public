'use client';

import { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Copy,
  Eye,
  EyeOff,
  Lock,
  PaintBucket,
  Paintbrush,
  Pencil,
  Trash2,
  Unlock,
} from 'lucide-react';
import type { DesignEngine } from '@vewport/design-engine';
import { cn } from '@/lib/utils';

export interface CanvasContextMenuState {
  open: boolean;
  x: number;
  y: number;
  targetId: string | null;
}

interface CanvasContextMenuProps {
  state: CanvasContextMenuState;
  engine: DesignEngine | null;
  selectedIds: readonly string[];
  onClose: () => void;
  onRequestRename: (id: string) => void;
}

interface MenuItemConfig {
  key: string;
  label: string;
  icon: typeof Copy;
  action: () => void;
  shortcut?: string;
  variant?: 'default' | 'danger';
  disabled?: boolean;
}

function readBoolean(obj: unknown, key: string, fallback: boolean): boolean {
  if (!obj || typeof obj !== 'object') return fallback;
  const data = (obj as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return fallback;
  const value = (data as Record<string, unknown>)[key];
  return typeof value === 'boolean' ? value : fallback;
}

export function CanvasContextMenu({
  state,
  engine,
  selectedIds,
  onClose,
  onRequestRename,
}: CanvasContextMenuProps): JSX.Element | null {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!state.open) return;

    const handlePointerDown = (event: PointerEvent): void => {
      const node = ref.current;
      if (!node) return;
      if (event.target instanceof Node && node.contains(event.target)) return;
      onClose();
    };
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    const handleScroll = (): void => onClose();
    const handleResize = (): void => onClose();

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [state.open, onClose]);

  if (!state.open || !engine) return null;

  const ids: string[] = state.targetId
    ? selectedIds.includes(state.targetId)
      ? Array.from(selectedIds)
      : [state.targetId]
    : Array.from(selectedIds);

  const hasSelection = ids.length > 0;
  const primaryObj = ids.length > 0 ? engine.getElement(ids[0]!) : null;
  const isLocked = readBoolean(primaryObj, 'layerLocked', false);
  const isHidden = readBoolean(primaryObj, 'layerHidden', false);

  const runAndClose = (fn: () => void): (() => void) => {
    return () => {
      try {
        fn();
      } finally {
        onClose();
      }
    };
  };

  const items: MenuItemConfig[] = [
    {
      key: 'rename',
      label: 'Rename layer',
      icon: Pencil,
      shortcut: 'F2',
      disabled: ids.length !== 1,
      action: runAndClose(() => {
        if (ids.length === 1) onRequestRename(ids[0]!);
      }),
    },
    {
      key: 'duplicate',
      label: 'Duplicate',
      icon: Copy,
      shortcut: 'Ctrl+D',
      disabled: !hasSelection,
      action: runAndClose(() => {
        for (const id of ids) {
          try {
            engine.duplicateElement(id);
          } catch {
            // skip missing
          }
        }
      }),
    },
    {
      key: 'copy-style',
      label: 'Copy style',
      icon: Paintbrush,
      shortcut: 'Ctrl+Alt+C',
      disabled: ids.length !== 1,
      action: runAndClose(() => {
        if (ids.length === 1) {
          engine.selectElement(ids[0]!);
          engine.copyStyleFromSelection();
        }
      }),
    },
    {
      key: 'paste-style',
      label: 'Paste style',
      icon: PaintBucket,
      shortcut: 'Ctrl+Alt+V',
      disabled: !hasSelection || !engine.hasStyleClipboard(),
      action: runAndClose(() => {
        engine.selectElements(ids);
        engine.pasteStyleToSelection();
      }),
    },
    {
      key: 'bring-forward',
      label: 'Bring forward',
      icon: ArrowUp,
      shortcut: 'Ctrl+]',
      disabled: !hasSelection,
      action: runAndClose(() => {
        for (const id of ids) engine.bringForward(id);
      }),
    },
    {
      key: 'send-backward',
      label: 'Send backward',
      icon: ArrowDown,
      shortcut: 'Ctrl+[',
      disabled: !hasSelection,
      action: runAndClose(() => {
        for (const id of ids) engine.sendBackward(id);
      }),
    },
    {
      key: 'bring-to-front',
      label: 'Bring to front',
      icon: ArrowUpToLine,
      shortcut: 'Ctrl+Shift+]',
      disabled: !hasSelection,
      action: runAndClose(() => {
        for (const id of ids) engine.bringToFront(id);
      }),
    },
    {
      key: 'send-to-back',
      label: 'Send to back',
      icon: ArrowDownToLine,
      shortcut: 'Ctrl+Shift+[',
      disabled: !hasSelection,
      action: runAndClose(() => {
        for (const id of ids) engine.sendToBack(id);
      }),
    },
    {
      key: 'lock',
      label: isLocked ? 'Unlock' : 'Lock',
      icon: isLocked ? Unlock : Lock,
      disabled: !hasSelection,
      action: runAndClose(() => {
        const next = !isLocked;
        for (const id of ids) engine.setLayerLock(id, next);
      }),
    },
    {
      key: 'hide',
      label: isHidden ? 'Show' : 'Hide',
      icon: isHidden ? Eye : EyeOff,
      disabled: !hasSelection,
      action: runAndClose(() => {
        const next = !isHidden;
        for (const id of ids) engine.setLayerVisibility(id, !next);
      }),
    },
    {
      key: 'delete',
      label: 'Delete',
      icon: Trash2,
      shortcut: 'Del',
      disabled: !hasSelection,
      variant: 'danger',
      action: runAndClose(() => {
        for (const id of ids) {
          try {
            engine.removeElement(id);
          } catch {
            // skip missing
          }
        }
      }),
    },
  ];

  // Clamp menu to viewport to avoid spawning off-screen on right edge.
  const MENU_WIDTH = 224;
  const MENU_MAX_HEIGHT = 360;
  const left = Math.min(state.x, window.innerWidth - MENU_WIDTH - 8);
  const top = Math.min(state.y, window.innerHeight - MENU_MAX_HEIGHT - 8);

  return (
    <div
      ref={ref}
      role="menu"
      aria-label="Canvas context menu"
      data-testid="canvas-context-menu"
      style={{ left, top, width: MENU_WIDTH, maxHeight: MENU_MAX_HEIGHT }}
      className="fixed z-dropdown overflow-y-auto rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-1)] py-1 text-sm shadow-xl"
    >
      {items.map((item, index) => {
        const isDivider =
          item.key === 'bring-forward' || item.key === 'lock' || item.key === 'delete';
        const Icon = item.icon;
        return (
          <div key={item.key}>
            {isDivider && index > 0 && (
              <div aria-hidden className="my-1 h-px bg-[color:var(--border-1)]" />
            )}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={item.action}
              data-testid={`context-menu-${item.key}`}
              className={cn(
                'flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors',
                'focus-visible:outline-none focus-visible:bg-[color:var(--surface-2)]',
                item.disabled
                  ? 'cursor-not-allowed text-[color:var(--text-3)]'
                  : item.variant === 'danger'
                  ? 'text-[color:var(--error-300)] hover:bg-[color:color-mix(in_oklch,var(--error-500)_14%,transparent)]'
                  : 'text-[color:var(--text-1)] hover:bg-[color:var(--surface-2)]',
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="block flex-1 truncate">{item.label}</span>
              {item.shortcut && (
                <span className="ml-auto text-xs text-[color:var(--text-3)]">{item.shortcut}</span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
