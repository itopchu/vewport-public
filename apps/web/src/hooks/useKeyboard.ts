'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import type { DesignEngine } from '@vewport/design-engine';
import { ElementType } from '@vewport/shared-types';
import { useDesignerStore } from '@/stores/designerStore';
import {
  addElementAtClickPosition,
  type ElementPanelItemId,
} from '@/components/designer/designer-utils';
import { readFabricNumber } from '@/components/designer/element-data';
import { triggerDesignerSaveNow } from '@/hooks/useAutoSave';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  const el = target as HTMLElement;
  if (el instanceof HTMLInputElement) return true;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLSelectElement) return true;
  if (typeof el.isContentEditable === 'boolean' && el.isContentEditable) {
    return true;
  }
  if (typeof el.getAttribute === 'function') {
    const attr = el.getAttribute('contenteditable');
    if (attr !== null && attr !== 'false') return true;
  }
  return false;
}

function cmd(e: KeyboardEvent): boolean {
  return e.ctrlKey || e.metaKey;
}

/**
 * Bare-letter insert shortcuts. These keys are advertised in the
 * keyboard cheat sheet (KeyboardShortcutsOverlay "Insert" group) but had
 * no handler — pressing them did nothing, which broke trust in the whole
 * sheet. Mapped to the same catalog ids the element panel uses so
 * keyboard insert and click/drag insert are identical.
 */
const INSERT_SHORTCUTS: Record<string, ElementPanelItemId> = {
  t: 'text.body',
  r: 'shape.rectangle',
  o: 'shape.ellipse',
  l: 'shape.line',
};

export function useKeyboard(engine: DesignEngine | null): void {
  const t = useTranslations('designer.keyboard');

  useEffect(() => {
    if (!engine) return;

    const handler = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target)) return;

      const store = useDesignerStore.getState();
      const selectedIds = store.selectedIds;

      const hasCmd = cmd(e);
      const key = e.key;

      // --- Timeline play/pause (spacebar, when timeline is open) ---
      // Placed before every other handler so the shortcut wins against
      // any future same-key binding. `event.code` is used instead of
      // `event.key` because `key` is the literal space character ' ',
      // which is slightly awkward to match defensively.
      if (!hasCmd && e.code === 'Space' && store.timelineOpen) {
        e.preventDefault();
        store.setTimelineIsPlaying(!store.timelinePlayhead.isPlaying);
        return;
      }

      // --- Undo / redo ---
      if (hasCmd && !e.shiftKey && (key === 'z' || key === 'Z')) {
        e.preventDefault();
        void engine.undo();
        return;
      }
      if (hasCmd && e.shiftKey && (key === 'z' || key === 'Z')) {
        e.preventDefault();
        void engine.redo();
        return;
      }
      // Ctrl+Y is the Windows convention for redo; aliased to Ctrl+Shift+Z.
      if (hasCmd && !e.shiftKey && (key === 'y' || key === 'Y')) {
        e.preventDefault();
        void engine.redo();
        return;
      }

      // --- Copy / paste STYLE (format painter) ---
      // Ctrl/Cmd+Alt+C / +V — matches Figma. Placed before the plain Ctrl+C/V
      // (which don't check Alt) so the modifier combo wins. `e.code` is used
      // because Alt mangles `e.key` into a special character on some layouts.
      if (hasCmd && e.altKey && e.code === 'KeyC') {
        e.preventDefault();
        if (engine.copyStyleFromSelection()) {
          notify.success(t('styleCopied'));
        }
        return;
      }
      if (hasCmd && e.altKey && e.code === 'KeyV') {
        e.preventDefault();
        if (engine.pasteStyleToSelection()) {
          notify.success(t('stylePasted'));
        }
        return;
      }

      // --- Clipboard (internal) ---
      if (hasCmd && !e.shiftKey && (key === 'c' || key === 'C')) {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        store.setClipboard(selectedIds);
        return;
      }
      if (hasCmd && !e.shiftKey && (key === 'v' || key === 'V')) {
        const ids = store.clipboard;
        if (ids.length === 0) return;
        e.preventDefault();
        const pasted: string[] = [];
        for (const id of ids) {
          try {
            const newId = engine.duplicateElement(id);
            pasted.push(newId);
          } catch {
            // Source element was removed; skip.
          }
        }
        if (pasted.length > 0) store.setSelectedIds(pasted);
        return;
      }
      if (hasCmd && !e.shiftKey && (key === 'd' || key === 'D')) {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        const duplicated: string[] = [];
        for (const id of selectedIds) {
          try {
            duplicated.push(engine.duplicateElement(id));
          } catch {
            // Skip.
          }
        }
        if (duplicated.length > 0) store.setSelectedIds(duplicated);
        return;
      }

      // --- Delete ---
      if (!hasCmd && (key === 'Delete' || key === 'Backspace')) {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        for (const id of selectedIds) {
          try {
            engine.removeElement(id);
          } catch {
            // Skip.
          }
        }
        return;
      }

      // --- Select all ---
      if (hasCmd && !e.shiftKey && (key === 'a' || key === 'A')) {
        e.preventDefault();
        engine.selectAll();
        return;
      }

      // --- Group / ungroup ---
      if (hasCmd && !e.shiftKey && (key === 'g' || key === 'G')) {
        e.preventDefault();
        // Toggle: a single selected group ungroups; otherwise group
        // the selection. (Ctrl+Shift+G still always ungroups.)
        const onlyGroup =
          selectedIds.length === 1 &&
          engine
            .getLayerTree()
            .some(
              (n) =>
                n.id === selectedIds[0] && n.type === ElementType.GROUP,
            );
        try {
          if (onlyGroup) {
            engine.ungroupSelected();
            notify.success(t('ungrouped'));
          } else {
            engine.groupSelected();
            notify.success(t('grouped'));
          }
        } catch (err: unknown) {
          notify.info(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      if (hasCmd && e.shiftKey && (key === 'g' || key === 'G')) {
        e.preventDefault();
        try {
          engine.ungroupSelected();
          notify.success(t('ungrouped'));
        } catch (err: unknown) {
          notify.info(err instanceof Error ? err.message : String(err));
        }
        return;
      }

      // --- Focus selection (center the view) ---
      if (!hasCmd && !e.shiftKey && (key === 'f' || key === 'F')) {
        e.preventDefault();
        store.requestFocusSelection();
        return;
      }

      // --- Save ---
      if (hasCmd && !e.shiftKey && (key === 's' || key === 'S')) {
        e.preventDefault();
        engine.flushHistory();
        void triggerDesignerSaveNow();
        return;
      }
      if (hasCmd && e.shiftKey && (key === 's' || key === 'S')) {
        e.preventDefault();
        engine.flushHistory();
        store.setSaveVersionDialogOpen(true);
        return;
      }

      // --- Zoom ---
      // Route through the viewport's tween so +/- and Ctrl+0 ease
      // smoothly and stay anchored to the viewport centre.
      if (!hasCmd && (key === '+' || key === '=')) {
        e.preventDefault();
        store.requestZoom({ kind: 'in' });
        return;
      }
      if (!hasCmd && key === '-') {
        e.preventDefault();
        store.requestZoom({ kind: 'out' });
        return;
      }
      if (hasCmd && !e.shiftKey && key === '0') {
        e.preventDefault();
        store.requestZoom({ kind: 'fit' });
        return;
      }

      // --- Layer ordering ---
      if (hasCmd && !e.shiftKey && key === ']') {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        for (const id of selectedIds) engine.bringForward(id);
        return;
      }
      if (hasCmd && !e.shiftKey && key === '[') {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        for (const id of selectedIds) engine.sendBackward(id);
        return;
      }
      if (hasCmd && e.shiftKey && key === ']') {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        for (const id of selectedIds) engine.bringToFront(id);
        return;
      }
      if (hasCmd && e.shiftKey && key === '[') {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        for (const id of selectedIds) engine.sendToBack(id);
        return;
      }

      // --- Arrow keys (nudge) ---
      if (
        !hasCmd &&
        (key === 'ArrowUp' ||
          key === 'ArrowDown' ||
          key === 'ArrowLeft' ||
          key === 'ArrowRight')
      ) {
        if (selectedIds.length === 0) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        for (const id of selectedIds) {
          const obj = engine.getElement(id);
          if (!obj) continue;
          const left = readFabricNumber(obj, 'left') ?? 0;
          const top = readFabricNumber(obj, 'top') ?? 0;
          if (key === 'ArrowLeft') {
            engine.updateElementProperties(id, { left: left - step });
          } else if (key === 'ArrowRight') {
            engine.updateElementProperties(id, { left: left + step });
          } else if (key === 'ArrowUp') {
            engine.updateElementProperties(id, { top: top - step });
          } else {
            engine.updateElementProperties(id, { top: top + step });
          }
        }
        return;
      }

      // --- F2 rename selected layer ---
      if (!hasCmd && key === 'F2') {
        if (selectedIds.length !== 1) return;
        e.preventDefault();
        store.setRenamingLayerId(selectedIds[0]!);
        return;
      }

      // --- Tab / Shift+Tab cycle selection through canvas elements ---
      if (!hasCmd && key === 'Tab') {
        const tree = engine.getLayerTree();
        if (tree.length === 0) return;
        e.preventDefault();
        // Top-most layer first matches the layers panel order; reverse for
        // bottom-up traversal. The cycle order is bottom→top so Tab reads
        // elements like a stacking-z hop "next on top".
        const orderedIds = tree.map((node) => node.id).reverse();
        const currentIndex = selectedIds[0]
          ? orderedIds.indexOf(selectedIds[0])
          : -1;
        const direction = e.shiftKey ? -1 : 1;
        const nextIndex =
          currentIndex < 0
            ? direction === 1
              ? 0
              : orderedIds.length - 1
            : (currentIndex + direction + orderedIds.length) % orderedIds.length;
        const nextId = orderedIds[nextIndex];
        if (nextId) engine.selectElement(nextId);
        return;
      }

      // --- Insert elements (T/R/O/L — matches the cheat sheet) ---
      if (!hasCmd && !e.altKey) {
        const insertItem = INSERT_SHORTCUTS[key.toLowerCase()];
        if (insertItem) {
          e.preventDefault();
          // Centres on the canvas (or cascades off the single selection)
          // and selects the new element — same as click-to-add.
          addElementAtClickPosition(engine, insertItem, store.selectedIds);
          return;
        }
      }

      // --- Deselect (or close timeline when open) ---
      if (!hasCmd && key === 'Escape') {
        if (store.timelineOpen) {
          store.closeTimeline();
          return;
        }
        engine.deselectAll();
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [engine, t]);
}
