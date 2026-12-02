'use client';

import { useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { useTranslations } from 'next-intl';
import {
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  MoreVertical,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import type { MediaFolderTreeNode } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import {
  ALL_MEDIA_SCOPE,
  ROOT_FOLDER_SCOPE,
  type FolderScope,
  type FolderDropData,
} from './folder-scope';

interface MediaFolderTreeProps {
  /** The org's folder forest (root nodes, each nesting `children`). */
  tree: MediaFolderTreeNode[];
  /** The active scope: `null` (all media), `'root'`, or a folder id. */
  scope: FolderScope;
  onScopeChange: (scope: FolderScope) => void;
  /** Create a subfolder under the given parent (`null` ⇒ root). */
  onCreateFolder: (parentId: string | null) => void;
  onRenameFolder: (folder: MediaFolderTreeNode) => void;
  onDeleteFolder: (folder: MediaFolderTreeNode) => void;
  /** Loading flag from the folder query — shows a skeleton hint while true. */
  isLoading?: boolean;
}

const MAX_DEPTH = 6;

/**
 * The file-manager sidebar (RFC §10). Renders "All media" + "Root" pseudo-rows
 * and the folder forest, each row a drop target for drag-to-move and a click
 * target that drives the `?folderId=` scope. Expand/collapse is local UI state.
 *
 * "All media" is a filter, not a place, so it is NOT a drop target (you cannot
 * drop "somewhere"); "Root" and every folder ARE drop targets.
 */
export function MediaFolderTree({
  tree,
  scope,
  onScopeChange,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  isLoading = false,
}: MediaFolderTreeProps): JSX.Element {
  const t = useTranslations('media.folders');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (id: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <nav aria-label={t('navLabel')} data-testid="media-folder-tree" className="flex flex-col">
      <div className="flex items-center justify-between px-2 pb-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          {t('heading')}
        </span>
        <button
          type="button"
          onClick={() => onCreateFolder(null)}
          aria-label={t('newRootFolderAria')}
          title={t('newRootFolder')}
          data-testid="folder-new-root"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
        >
          <FolderPlus className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <ul className="flex flex-col gap-0.5">
        {/* All media — a pure filter, never a drop target. */}
        <li>
          <ScopeRow
            icon={ImageIcon}
            label={t('allMedia')}
            active={scope === ALL_MEDIA_SCOPE}
            onClick={() => onScopeChange(ALL_MEDIA_SCOPE)}
            testId="folder-scope-all"
          />
        </li>

        {/* Root — un-foldered assets; a valid drop target. */}
        <li>
          <FolderDropRow target={ROOT_FOLDER_SCOPE}>
            {(isOver) => (
              <ScopeRow
                icon={Folder}
                label={t('root')}
                active={scope === ROOT_FOLDER_SCOPE}
                isOver={isOver}
                onClick={() => onScopeChange(ROOT_FOLDER_SCOPE)}
                testId="folder-scope-root"
              />
            )}
          </FolderDropRow>
        </li>

        {isLoading && tree.length === 0 ? (
          <li className="px-2 py-2 text-xs text-text-tertiary" data-testid="folder-tree-loading">
            {t('loading')}
          </li>
        ) : tree.length === 0 ? (
          <li className="px-2 py-3">
            <button
              type="button"
              onClick={() => onCreateFolder(null)}
              data-testid="folder-tree-empty-cta"
              className="inline-flex w-full items-center gap-2 rounded-md border border-dashed border-border px-2 py-2 text-xs text-text-secondary transition-colors hover:border-[color:var(--border-2)] hover:text-text-primary"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {t('emptyCreateFirst')}
            </button>
          </li>
        ) : (
          tree.map((node) => (
            <FolderNodeRow
              key={node.id}
              node={node}
              depth={0}
              scope={scope}
              expanded={expanded}
              onToggle={toggle}
              onScopeChange={onScopeChange}
              onCreateFolder={onCreateFolder}
              onRenameFolder={onRenameFolder}
              onDeleteFolder={onDeleteFolder}
            />
          ))
        )}
      </ul>
    </nav>
  );
}

interface FolderNodeRowProps {
  node: MediaFolderTreeNode;
  depth: number;
  scope: FolderScope;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onScopeChange: (scope: FolderScope) => void;
  onCreateFolder: (parentId: string | null) => void;
  onRenameFolder: (folder: MediaFolderTreeNode) => void;
  onDeleteFolder: (folder: MediaFolderTreeNode) => void;
}

function FolderNodeRow({
  node,
  depth,
  scope,
  expanded,
  onToggle,
  onScopeChange,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
}: FolderNodeRowProps): JSX.Element {
  const t = useTranslations('media.folders');
  const hasChildren = node.children.length > 0;
  const isOpen = expanded.has(node.id);
  const active = scope === node.id;
  const [menuOpen, setMenuOpen] = useState(false);
  // Cap the indent so deep trees never push content off a narrow drawer.
  const indentRem = Math.min(depth, MAX_DEPTH) * 0.75;

  return (
    <li>
      <FolderDropRow target={node.id}>
        {(isOver) => (
          <div
            className={cn(
              'group/folder flex items-center rounded-md pr-1 transition-colors',
              active
                ? 'bg-accent-primary-muted text-text-primary'
                : 'text-text-secondary hover:bg-bg-tertiary',
              isOver && 'ring-2 ring-inset ring-accent-primary',
            )}
            style={{ paddingLeft: `${indentRem}rem` }}
            data-testid="folder-node"
            data-folder-id={node.id}
          >
            <button
              type="button"
              onClick={() => onToggle(node.id)}
              aria-label={isOpen ? t('collapse') : t('expand')}
              aria-expanded={hasChildren ? isOpen : undefined}
              className={cn(
                'inline-flex h-8 w-6 shrink-0 items-center justify-center rounded text-text-tertiary transition-transform',
                !hasChildren && 'invisible',
                isOpen && 'rotate-90',
              )}
              data-testid="folder-toggle"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </button>

            <button
              type="button"
              onClick={() => onScopeChange(node.id)}
              className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
              data-testid="folder-select"
              aria-current={active ? 'true' : undefined}
            >
              {isOpen && hasChildren ? (
                <FolderOpen className="h-4 w-4 shrink-0" aria-hidden />
              ) : (
                <Folder className="h-4 w-4 shrink-0" aria-hidden />
              )}
              <span className="truncate" title={node.name}>
                {node.name}
              </span>
            </button>

            <FolderRowMenu
              open={menuOpen}
              onOpenChange={setMenuOpen}
              onNewSubfolder={() => onCreateFolder(node.id)}
              onRename={() => onRenameFolder(node)}
              onDelete={() => onDeleteFolder(node)}
            />
          </div>
        )}
      </FolderDropRow>

      {hasChildren && isOpen && (
        <ul className="flex flex-col gap-0.5">
          {node.children.map((child) => (
            <FolderNodeRow
              key={child.id}
              node={child}
              depth={depth + 1}
              scope={scope}
              expanded={expanded}
              onToggle={onToggle}
              onScopeChange={onScopeChange}
              onCreateFolder={onCreateFolder}
              onRenameFolder={onRenameFolder}
              onDeleteFolder={onDeleteFolder}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

interface FolderRowMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewSubfolder: () => void;
  onRename: () => void;
  onDelete: () => void;
}

/**
 * Per-folder overflow menu (new subfolder / rename / delete). A lightweight
 * click-to-toggle popover — the app has no shared dropdown primitive, so this
 * matches the inline-button idiom used elsewhere in the media UI while staying
 * keyboard-reachable. Closes on action and on outside blur.
 */
function FolderRowMenu({
  open,
  onOpenChange,
  onNewSubfolder,
  onRename,
  onDelete,
}: FolderRowMenuProps): JSX.Element {
  const t = useTranslations('media.folders');
  const tActions = useTranslations('media.actions');
  const tCommon = useTranslations('common');

  return (
    <div className="relative shrink-0" onBlur={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onOpenChange(false);
    }}>
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('folderMenuAria')}
        data-testid="folder-menu-trigger"
        className={cn(
          'inline-flex h-8 w-8 items-center justify-center rounded text-text-tertiary transition-colors max-lg:h-11 max-lg:w-11 hover:bg-bg-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
          'opacity-100 lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover/folder:opacity-100',
          open && 'opacity-100',
        )}
      >
        <MoreVertical className="h-3.5 w-3.5" aria-hidden />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="folder-menu"
          className="absolute right-0 top-full z-30 mt-1 w-44 overflow-hidden rounded-md border border-border bg-bg-secondary py-1 shadow-lg"
        >
          <FolderMenuItem
            icon={FolderPlus}
            label={t('newSubfolder')}
            testId="folder-menu-new-sub"
            onSelect={() => {
              onOpenChange(false);
              onNewSubfolder();
            }}
          />
          <FolderMenuItem
            icon={Pencil}
            label={tActions('rename')}
            testId="folder-menu-rename"
            onSelect={() => {
              onOpenChange(false);
              onRename();
            }}
          />
          <FolderMenuItem
            icon={Trash2}
            label={tCommon('delete')}
            testId="folder-menu-delete"
            destructive
            onSelect={() => {
              onOpenChange(false);
              onDelete();
            }}
          />
        </div>
      )}
    </div>
  );
}

interface FolderMenuItemProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  testId?: string;
  destructive?: boolean;
  onSelect: () => void;
}

function FolderMenuItem({
  icon: Icon,
  label,
  testId,
  destructive = false,
  onSelect,
}: FolderMenuItemProps): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      data-testid={testId}
      className={cn(
        'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors',
        destructive
          ? 'text-[color:var(--tone-error-fg)] hover:bg-[color:var(--tone-error-bg)]'
          : 'text-text-secondary hover:bg-bg-tertiary hover:text-text-primary',
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {label}
    </button>
  );
}

interface ScopeRowProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  active: boolean;
  isOver?: boolean;
  onClick: () => void;
  testId?: string;
}

function ScopeRow({
  icon: Icon,
  label,
  active,
  isOver = false,
  onClick,
  testId,
}: ScopeRowProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
        active
          ? 'bg-accent-primary-muted text-text-primary'
          : 'text-text-secondary hover:bg-bg-tertiary',
        isOver && 'ring-2 ring-inset ring-accent-primary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
      )}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </button>
  );
}

interface FolderDropRowProps {
  target: string;
  children: (isOver: boolean) => JSX.Element;
}

/**
 * Wraps a folder/root row as a dnd-kit droppable. The render-prop hands the
 * `isOver` state down so the wrapped row can show the drop affordance. The
 * `data` payload tells the page-level `onDragEnd` which folder to move into.
 */
function FolderDropRow({ target, children }: FolderDropRowProps): JSX.Element {
  const data: FolderDropData = { kind: 'folder-drop', target };
  const { setNodeRef, isOver } = useDroppable({
    id: `folder-drop:${target}`,
    data,
  });
  return (
    <div ref={setNodeRef} data-testid="folder-drop" data-folder-target={target}>
      {children(isOver)}
    </div>
  );
}
