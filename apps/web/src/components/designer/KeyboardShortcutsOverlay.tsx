'use client';

/**
 * KeyboardShortcutsOverlay (designer) — pressed-`?` cheat sheet.
 *
 * A thin wrapper over the shared {@link SharedKeyboardShortcutsOverlay} that
 * supplies the designer's shortcut list and namespace. Shift+/ (reported as
 * `?`) toggles it while the designer is mounted; Esc closes it. The shortcut
 * list is hand-maintained next to the actual key handlers in
 * src/hooks/useKeyboard.ts — when you add a new shortcut there, add a row here.
 *
 * Mounted from DesignerShell so it overlays the whole designer surface but
 * stays tied to the designer route lifecycle.
 */

import { useTranslations } from 'next-intl';
import {
  KeyboardShortcutsOverlay as SharedKeyboardShortcutsOverlay,
  type ShortcutGroup,
} from '@/components/shared/KeyboardShortcutsOverlay';

/**
 * Custom DOM event name. Any component can dispatch this to toggle the cheat
 * sheet without depending on the overlay's internal state:
 *   window.dispatchEvent(new Event(SHORTCUTS_TOGGLE_EVENT));
 * The View-menu entry uses this.
 */
export const SHORTCUTS_TOGGLE_EVENT = 'designer:toggle-shortcuts';

const GROUPS: ShortcutGroup[] = [
  {
    titleKey: 'selectionGroupTitle',
    rows: [
      { keys: 'Ctrl+A', descriptionKey: 'selectAllElementsShortcut' },
      { keys: 'Esc', descriptionKey: 'clearSelectionShortcut' },
      { keys: 'Delete / Backspace', descriptionKey: 'deleteElementsShortcut' },
    ],
  },
  {
    titleKey: 'historyGroupTitle',
    rows: [
      { keys: 'Ctrl+Z', descriptionKey: 'undoShortcut' },
      { keys: 'Ctrl+Shift+Z', descriptionKey: 'redoShortcut' },
      { keys: 'Ctrl+Y', descriptionKey: 'redoWindowsAliasShortcut' },
    ],
  },
  {
    titleKey: 'clipboardGroupTitle',
    rows: [
      { keys: 'Ctrl+C', descriptionKey: 'copySelectionShortcut' },
      { keys: 'Ctrl+V', descriptionKey: 'pasteAtCursorShortcut' },
      { keys: 'Ctrl+D', descriptionKey: 'duplicateSelectionShortcut' },
      { keys: 'Ctrl+Alt+C', descriptionKey: 'copyStyleShortcut' },
      { keys: 'Ctrl+Alt+V', descriptionKey: 'pasteStyleShortcut' },
    ],
  },
  {
    titleKey: 'groupingGroupTitle',
    rows: [
      { keys: 'Ctrl+G', descriptionKey: 'groupElementsShortcut' },
      { keys: 'Ctrl+Shift+G', descriptionKey: 'ungroupShortcut' },
    ],
  },
  {
    titleKey: 'saveGroupTitle',
    rows: [
      { keys: 'Ctrl+S', descriptionKey: 'saveNowShortcut' },
      { keys: 'Ctrl+Shift+S', descriptionKey: 'saveAsNewVersionShortcut' },
    ],
  },
  {
    titleKey: 'zoomPanGroupTitle',
    rows: [
      { keys: '+ / =', descriptionKey: 'zoomInShortcut' },
      { keys: '-', descriptionKey: 'zoomOutShortcut' },
      { keys: 'Ctrl+0', descriptionKey: 'zoomToFitShortcut' },
      { keys: 'Ctrl+Wheel', descriptionKey: 'zoomAroundCursorShortcut' },
      { keys: 'Space + drag', descriptionKey: 'panCanvasSpaceShortcut' },
      { keys: 'Middle-click + drag', descriptionKey: 'panCanvasMouseShortcut' },
    ],
  },
  {
    titleKey: 'insertGroupTitle',
    rows: [
      { keys: 'T', descriptionKey: 'newTextElementShortcut' },
      { keys: 'R', descriptionKey: 'newRectangleShortcut' },
      { keys: 'O', descriptionKey: 'newEllipseShortcut' },
      { keys: 'L', descriptionKey: 'newLineShortcut' },
    ],
  },
  {
    titleKey: 'helpGroupTitle',
    rows: [{ keys: '?', descriptionKey: 'openCheatSheetShortcut' }],
  },
];

export function KeyboardShortcutsOverlay(): JSX.Element | null {
  const t = useTranslations('designer.shortcuts');
  // Quick canvas-navigation tip — used to live as a floating chip inside the
  // canvas viewport. Surfaced as the overlay's top note so the canvas is
  // uncluttered.
  const panHint = (
    <div
      data-testid="designer-pan-hint"
      className="flex items-center gap-2 rounded-md border border-[color:var(--border-2)] bg-[color:var(--surface-1)]/90 px-3 py-1.5 text-xs text-[color:var(--text-2)] shadow-sm backdrop-blur"
      role="note"
      aria-label={t('canvasNavigationShortcutsAriaLabel')}
    >
      <span className="font-mono text-2xs text-[color:var(--text-3)]">
        {t('canvasNavigationHint')}
      </span>
    </div>
  );

  return (
    <SharedKeyboardShortcutsOverlay
      namespace="designer.shortcuts"
      groups={GROUPS}
      toggleEvent={SHORTCUTS_TOGGLE_EVENT}
      topNote={panHint}
    />
  );
}
