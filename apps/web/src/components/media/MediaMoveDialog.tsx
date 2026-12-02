'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronRight, Folder, FolderRoot } from 'lucide-react';
import type { MediaFolderTreeNode } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { cn } from '@/lib/utils';
import { ROOT_FOLDER_SCOPE, type MoveTarget } from './folder-scope';

export interface MoveDialogState {
  /** Asset ids being moved (1 for a card action, N for a bulk action). */
  assetIds: string[];
  /** Display name for the single-asset case; ignored for bulk. */
  singleName?: string;
}

interface MediaMoveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: MoveDialogState | null;
  tree: MediaFolderTreeNode[];
  /** Performs the move for every asset id to the chosen target. */
  onConfirm: (target: MoveTarget) => Promise<void>;
}

/**
 * Non-drag "Move to…" folder picker (RFC §10) — the a11y + mobile fallback for
 * drag-to-move. Works for a single card action or a bulk selection. Lists the
 * "Root" target plus the full folder forest as a flat, indented, selectable
 * list (no nested expand needed in a modal; indentation conveys depth).
 */
export function MediaMoveDialog({
  open,
  onOpenChange,
  state,
  tree,
  onConfirm,
}: MediaMoveDialogProps): JSX.Element | null {
  const t = useTranslations('media.folders');
  const tCommon = useTranslations('common');
  const [target, setTarget] = useState<MoveTarget | null>(null);
  const [busy, setBusy] = useState(false);

  // Flatten the forest depth-first into selectable rows with a depth for indent.
  const rows = useMemo(() => flattenTree(tree), [tree]);

  if (!state) return null;

  const count = state.assetIds.length;

  const handleConfirm = async (): Promise<void> => {
    if (target === null) return;
    setBusy(true);
    try {
      await onConfirm(target);
      onOpenChange(false);
    } finally {
      setBusy(false);
      setTarget(null);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setTarget(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md" data-testid="move-dialog">
        <DialogHeader>
          <DialogTitle>{t('moveTitle')}</DialogTitle>
          <DialogDescription>
            {count === 1 && state.singleName
              ? t('moveDescriptionOne', { name: state.singleName })
              : t('moveDescriptionMany', { count })}
          </DialogDescription>
        </DialogHeader>

        <ul
          className="max-h-72 space-y-0.5 overflow-y-auto rounded-md border border-border p-1"
          data-testid="move-dialog-targets"
        >
          <li>
            <TargetRow
              icon={FolderRoot}
              label={t('root')}
              selected={target === ROOT_FOLDER_SCOPE}
              onSelect={() => setTarget(ROOT_FOLDER_SCOPE)}
              testId="move-target-root"
            />
          </li>
          {rows.map(({ node, depth }) => (
            <li key={node.id}>
              <TargetRow
                icon={Folder}
                label={node.name}
                depth={depth}
                selected={target === node.id}
                onSelect={() => setTarget(node.id)}
                testId="move-target-folder"
              />
            </li>
          ))}
          {rows.length === 0 && (
            <li className="px-2 py-3 text-center text-xs text-text-tertiary">
              {t('moveNoFolders')}
            </li>
          )}
        </ul>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            {tCommon('cancel')}
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={busy || target === null}
            data-testid="move-dialog-confirm"
          >
            {busy ? tCommon('saving') : t('moveConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface TargetRowProps {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  depth?: number;
  selected: boolean;
  onSelect: () => void;
  testId?: string;
}

function TargetRow({
  icon: Icon,
  label,
  depth = 0,
  selected,
  onSelect,
  testId,
}: TargetRowProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid={testId}
      aria-pressed={selected}
      className={cn(
        'flex w-full items-center gap-2 rounded px-2 py-2 text-left text-sm transition-colors',
        selected
          ? 'bg-accent-primary-muted text-text-primary'
          : 'text-text-secondary hover:bg-bg-tertiary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
      )}
      style={{ paddingLeft: `${0.5 + Math.min(depth, 6) * 0.75}rem` }}
    >
      {depth > 0 && (
        <ChevronRight className="h-3 w-3 shrink-0 text-text-tertiary" aria-hidden />
      )}
      <Icon className="h-4 w-4 shrink-0" aria-hidden />
      <span className="truncate flex-1">{label}</span>
      {selected && <Check className="h-4 w-4 shrink-0 text-accent-primary" aria-hidden />}
    </button>
  );
}

function flattenTree(
  tree: MediaFolderTreeNode[],
): Array<{ node: MediaFolderTreeNode; depth: number }> {
  const out: Array<{ node: MediaFolderTreeNode; depth: number }> = [];
  const walk = (nodes: MediaFolderTreeNode[], depth: number): void => {
    for (const node of nodes) {
      out.push({ node, depth });
      if (node.children.length > 0) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return out;
}
