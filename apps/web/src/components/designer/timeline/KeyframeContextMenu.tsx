'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnimationCategory,
  type AnimationEasing,
} from '@vewport/shared-types';
import type { DesignEngine } from '@vewport/design-engine';
import type { KeyframeRef } from '@/stores/designerStore';
import { cn } from '@/lib/utils';

/**
 * Session 6.8 Track A — right-click context menu for the timeline's
 * keyframe diamonds. Floats over the panel as a `position: fixed`
 * dropdown anchored to the cursor coordinates handed in by the
 * `KeyframeHandle.onContextMenu` callback.
 *
 * Operations are wired to the panel's existing batch handlers (Copy /
 * Paste / Delete / Set easing) so menu actions and keyboard shortcuts
 * always go through one code path. Duplicate is the only menu-only
 * affordance — it inserts a near-time clone of every selected keyframe
 * via the panel's `onDuplicate` callback.
 *
 * Closure model: any click outside the menu, an Escape press, or
 * activating an item triggers `onClose`. The outside-click handler is
 * registered on `document` so clicks on the canvas / sidebar / lane
 * background all dismiss the menu — and is cleaned up on unmount.
 */
interface KeyframeContextMenuProps {
  /**
   * The selection the menu acts on. Carried in (rather than read from
   * the store) so the panel can guarantee the right-clicked diamond is
   * folded into the selection BEFORE rendering the menu — without that
   * snapshot, a click on an unselected diamond would silently target
   * the previous selection.
   */
  activeKeyframes: ReadonlyArray<KeyframeRef>;
  engine: DesignEngine;
  category: AnimationCategory;
  /** Cursor position in viewport coordinates (clientX/clientY). */
  anchor: { x: number; y: number };
  onCopy: () => void;
  onPaste: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  /**
   * `null` clears any per-keyframe easing (back to "inherit from spec");
   * a concrete `AnimationEasing` writes that easing to every selected
   * keyframe via the panel's `handleBatchSetEasing`.
   */
  onSetEasing: (easing: AnimationEasing | null) => void;
  onClose: () => void;
}

interface MenuItem {
  testId: string;
  label: string;
  action: () => void;
  disabled?: boolean;
}

const EASING_OPTIONS: ReadonlyArray<{
  value: AnimationEasing | null;
  label: string;
  testId: string;
}> = [
  {
    value: null,
    label: 'Inherit',
    testId: 'kf-context-easing-inherit',
  },
  { value: 'linear', label: 'Linear', testId: 'kf-context-easing-linear' },
  { value: 'ease-in', label: 'Ease in', testId: 'kf-context-easing-ease-in' },
  {
    value: 'ease-out',
    label: 'Ease out',
    testId: 'kf-context-easing-ease-out',
  },
  {
    value: 'ease-in-out',
    label: 'Ease in + out',
    testId: 'kf-context-easing-ease-in-out',
  },
];

export function KeyframeContextMenu({
  activeKeyframes,
  engine,
  category,
  anchor,
  onCopy,
  onPaste,
  onDuplicate,
  onDelete,
  onSetEasing,
  onClose,
}: KeyframeContextMenuProps): JSX.Element {
  // Hooks must come before any conditional returns. The two refs +
  // state below all participate in the outside-click + Esc lifecycle
  // and in the easing submenu's open/close tracking; bailing early
  // would skip them on the first render.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _engine = engine;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _category = category;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _activeKeyframes = activeKeyframes;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [easingOpen, setEasingOpen] = useState(false);

  // Outside-click + Esc dismiss. Registered on `document` (mousedown,
  // not click, so the menu closes BEFORE the underlying control fires
  // its own click handler) plus a window-level keydown for Esc. Both
  // listeners clean up on unmount.
  useEffect(() => {
    const handleMouseDown = (event: MouseEvent): void => {
      const root = rootRef.current;
      if (!root) return;
      if (event.target instanceof Node && root.contains(event.target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const fireAndClose = useCallback(
    (action: () => void): (() => void) => {
      return (): void => {
        action();
        onClose();
      };
    },
    [onClose],
  );

  const items: ReadonlyArray<MenuItem> = [
    {
      testId: 'kf-context-copy',
      label: 'Copy',
      action: fireAndClose(onCopy),
    },
    {
      testId: 'kf-context-paste',
      label: 'Paste',
      action: fireAndClose(onPaste),
    },
    {
      testId: 'kf-context-duplicate',
      label: 'Duplicate',
      action: fireAndClose(onDuplicate),
    },
    {
      testId: 'kf-context-delete',
      label: 'Delete',
      action: fireAndClose(onDelete),
    },
  ];

  const handleEasingClick = useCallback(
    (easing: AnimationEasing | null) => (): void => {
      onSetEasing(easing);
      onClose();
    },
    [onClose, onSetEasing],
  );

  // Anchor the menu at the supplied client coords. We don't bother
  // measuring viewport overflow here — keyframe right-clicks sit deep
  // inside the timeline panel which is itself anchored to the bottom
  // of the viewport, so clipping is a non-issue at the panel's typical
  // 240px height. If we grow the menu later we can flip via
  // `getBoundingClientRect`.
  const style: React.CSSProperties = {
    position: 'fixed',
    left: anchor.x,
    top: anchor.y,
    zIndex: 60,
    minWidth: 180,
  };

  return (
    <div
      ref={rootRef}
      data-testid="kf-context-menu"
      role="menu"
      aria-label="Keyframe actions"
      className={cn(
        'rounded-md border border-border bg-bg-secondary py-1 text-xs shadow-lg',
        'text-text-primary',
      )}
      style={style}
    >
      {items.map((item) => (
        <button
          key={item.testId}
          type="button"
          data-testid={item.testId}
          role="menuitem"
          disabled={item.disabled === true}
          onClick={item.action}
          className={cn(
            'block w-full px-3 py-1.5 text-left transition-colors',
            'hover:bg-bg-tertiary',
            'disabled:cursor-not-allowed disabled:opacity-50',
          )}
        >
          {item.label}
        </button>
      ))}
      <div
        role="separator"
        aria-orientation="horizontal"
        className="my-1 h-px bg-border/60"
      />
      <div
        className="relative"
        onMouseEnter={() => setEasingOpen(true)}
        onMouseLeave={() => setEasingOpen(false)}
      >
        <button
          type="button"
          data-testid="kf-context-set-easing"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={easingOpen}
          onClick={() => setEasingOpen((open) => !open)}
          className={cn(
            'flex w-full items-center justify-between px-3 py-1.5 text-left transition-colors',
            'hover:bg-bg-tertiary',
          )}
        >
          <span>Set easing</span>
          <span aria-hidden="true" className="text-text-tertiary">
            {'▸'}
          </span>
        </button>
        {easingOpen && (
          <div
            data-testid="kf-context-easing-submenu"
            role="menu"
            aria-label="Set easing"
            className={cn(
              'absolute left-full top-0 ml-1 min-w-[10rem] rounded-md border border-border bg-bg-secondary py-1 shadow-lg',
            )}
          >
            {EASING_OPTIONS.map((opt) => (
              <button
                key={opt.testId}
                type="button"
                data-testid={opt.testId}
                role="menuitem"
                onClick={handleEasingClick(opt.value)}
                className={cn(
                  'block w-full px-3 py-1.5 text-left transition-colors',
                  'hover:bg-bg-tertiary',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
