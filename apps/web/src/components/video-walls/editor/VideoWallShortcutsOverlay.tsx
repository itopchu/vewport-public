'use client';

/**
 * VideoWallShortcutsOverlay — pressed-`?` cheat sheet for the video-wall
 * layout editor (SA-26). A thin wrapper over the shared
 * {@link SharedKeyboardShortcutsOverlay} supplying this editor's shortcut
 * list + namespace.
 *
 * The shortcut list is hand-maintained next to the real key handlers in
 * VideoWallEditor.tsx — when you add a shortcut there, add a row here.
 *
 * Mounted from VideoWallEditor so it overlays the whole editor surface but
 * stays tied to the editor route lifecycle.
 */

import {
  KeyboardShortcutsOverlay as SharedKeyboardShortcutsOverlay,
  type ShortcutGroup,
} from '@/components/shared/KeyboardShortcutsOverlay';

/**
 * Custom DOM event the toolbar's Keyboard button dispatches to toggle the
 * sheet without reaching into this component's state. Distinct from the
 * designer/composition toggles so editors never cross-trigger.
 */
export const VIDEOWALL_SHORTCUTS_TOGGLE_EVENT = 'videowall:toggle-shortcuts';

const GROUPS: ShortcutGroup[] = [
  {
    titleKey: 'selectionGroupTitle',
    rows: [
      { keys: 'Esc', descriptionKey: 'clearSelectionShortcut' },
      { keys: 'Delete / Backspace', descriptionKey: 'deleteSelectionShortcut' },
    ],
  },
  {
    titleKey: 'moveGroupTitle',
    rows: [
      { keys: 'Arrow keys', descriptionKey: 'nudgeShortcut' },
      { keys: 'Shift + Arrow', descriptionKey: 'nudgeFastShortcut' },
    ],
  },
  {
    titleKey: 'zoomPanGroupTitle',
    rows: [
      { keys: 'Ctrl+Wheel', descriptionKey: 'zoomAroundCursorShortcut' },
      { keys: 'Space + drag', descriptionKey: 'panCanvasSpaceShortcut' },
      { keys: 'Middle-click + drag', descriptionKey: 'panCanvasMouseShortcut' },
    ],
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

export function VideoWallShortcutsOverlay(): JSX.Element | null {
  return (
    <SharedKeyboardShortcutsOverlay
      namespace="videoWalls.editor.shortcuts"
      groups={GROUPS}
      toggleEvent={VIDEOWALL_SHORTCUTS_TOGGLE_EVENT}
      testId="videowall-shortcuts-overlay"
    />
  );
}
