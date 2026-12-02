'use client';

/**
 * CompositionShortcutsOverlay — pressed-`?` cheat sheet for the composition
 * editor (SA-23). A thin wrapper over the shared
 * {@link SharedKeyboardShortcutsOverlay} supplying the composition editor's
 * shortcut list + namespace.
 *
 * The shortcut list is hand-maintained next to the real key handlers in
 * CompositionEditor.tsx — when you add a shortcut there, add a row here.
 *
 * Mounted from CompositionEditor so it overlays the whole editor surface but
 * stays tied to the editor route lifecycle.
 */

import {
  KeyboardShortcutsOverlay as SharedKeyboardShortcutsOverlay,
  type ShortcutGroup,
} from '@/components/shared/KeyboardShortcutsOverlay';

/**
 * Custom DOM event the toolbar's Keyboard button dispatches to toggle the
 * sheet without reaching into this component's state. Distinct from the
 * designer/video-wall toggles so editors never cross-trigger.
 */
export const COMPOSITION_SHORTCUTS_TOGGLE_EVENT = 'composition:toggle-shortcuts';

const GROUPS: ShortcutGroup[] = [
  {
    titleKey: 'selectionGroupTitle',
    rows: [
      { keys: 'Esc', descriptionKey: 'clearSelectionShortcut' },
      { keys: 'Delete / Backspace', descriptionKey: 'deleteSelectionShortcut' },
    ],
  },
  {
    titleKey: 'zoomPanGroupTitle',
    rows: [
      { keys: 'Ctrl+Wheel', descriptionKey: 'zoomAroundCursorShortcut' },
      { keys: 'Space + drag', descriptionKey: 'panCanvasSpaceShortcut' },
      { keys: 'Middle-click + drag', descriptionKey: 'panCanvasMouseShortcut' },
      { keys: 'Fit', descriptionKey: 'fitToViewShortcut' },
    ],
  },
  {
    titleKey: 'viewGroupTitle',
    rows: [{ keys: 'P', descriptionKey: 'togglePreviewShortcut' }],
  },
  {
    titleKey: 'saveGroupTitle',
    rows: [{ keys: 'Ctrl+S', descriptionKey: 'saveNowShortcut' }],
  },
  {
    titleKey: 'helpGroupTitle',
    rows: [{ keys: '?', descriptionKey: 'openCheatSheetShortcut' }],
  },
];

export function CompositionShortcutsOverlay(): JSX.Element | null {
  return (
    <SharedKeyboardShortcutsOverlay
      namespace="compositions.editor.shortcuts"
      groups={GROUPS}
      toggleEvent={COMPOSITION_SHORTCUTS_TOGGLE_EVENT}
      testId="composition-shortcuts-overlay"
    />
  );
}
