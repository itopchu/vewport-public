/**
 * Folder-scope sentinels shared by the media file-manager UI (RFC §10).
 *
 * The media list is scoped three ways:
 *   - {@link ALL_MEDIA_SCOPE} — every asset across every folder (no
 *     `folderId` query param).
 *   - {@link ROOT_FOLDER_SCOPE} — only root-level, un-foldered assets (the
 *     server's literal `root` value).
 *   - a folder UUID — that folder's direct children.
 *
 * The UI tracks the active scope as a single value (`null` for all-media, the
 * literal `'root'`, or a uuid) and maps it to the wire param via
 * {@link scopeToFolderIdParam}.
 */

/** UI value for the "All media" pseudo-entry (no folder filter at all). */
export const ALL_MEDIA_SCOPE = null;

/** Server + UI literal for "root only" (un-foldered assets). */
export const ROOT_FOLDER_SCOPE = 'root';

/**
 * The active folder scope:
 *   - `null` → all media (every folder),
 *   - `'root'` → root-only,
 *   - a folder uuid → that folder.
 */
export type FolderScope = null | typeof ROOT_FOLDER_SCOPE | string;

/**
 * Map the active scope to the `folderId` query param the list query consumes.
 * `null` (all media) ⇒ `undefined` (omit the param entirely).
 */
export function scopeToFolderIdParam(scope: FolderScope): string | undefined {
  return scope === ALL_MEDIA_SCOPE ? undefined : scope;
}

/**
 * The destination a drop/move targets. `'root'` and a folder uuid are valid
 * drop targets; "all media" is NOT a drop target (it is a filter, not a place).
 * Maps to the `moveMedia` `folderId` arg (`'root'` ⇒ `null`).
 */
export type MoveTarget = typeof ROOT_FOLDER_SCOPE | string;

/** Map a drop/move target to the `moveMedia` `folderId` arg. */
export function targetToFolderId(target: MoveTarget): string | null {
  return target === ROOT_FOLDER_SCOPE ? null : target;
}

/** The folder a given asset currently lives in, expressed as a {@link MoveTarget}. */
export function assetMoveTarget(folderId: string | null | undefined): MoveTarget {
  return folderId ?? ROOT_FOLDER_SCOPE;
}

/** DnD drag-item data attached to a draggable media card/row. */
export interface MediaDragData {
  readonly kind: 'media';
  readonly assetId: string;
  readonly fileName: string;
  /** The asset's current folder, so a no-op drop onto its own folder is ignored. */
  readonly currentTarget: MoveTarget;
}

/** DnD droppable data attached to a folder-tree drop target. */
export interface FolderDropData {
  readonly kind: 'folder-drop';
  readonly target: MoveTarget;
}
