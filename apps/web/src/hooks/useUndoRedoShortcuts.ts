'use client';

import { useEffect } from 'react';

/**
 * Wires the conventional undo/redo keyboard shortcuts to a pair of
 * callbacks, for editors that keep their own history stack (the
 * composition composer + the video-wall editor).
 *
 *   - Undo:  Ctrl/Cmd + Z
 *   - Redo:  Ctrl/Cmd + Shift + Z   OR   Ctrl/Cmd + Y
 *
 * The handler is a no-op while the user is typing in a text field
 * (input / textarea / contenteditable / select) so it never steals the
 * browser's native text-undo inside a name or property field. Bound on
 * `window` so it works regardless of canvas focus.
 */
export function useUndoRedoShortcuts(
  undo: () => void,
  redo: () => void,
): void {
  useEffect(() => {
    const isTextEntry = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        el.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      if (isTextEntry(e.target)) return;

      // Ctrl/Cmd+Y, or Ctrl/Cmd+Shift+Z → redo. Ctrl/Cmd+Z → undo.
      if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
      } else if (key === 'z') {
        e.preventDefault();
        undo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);
}
