'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, MoreVertical, Pencil, Trash2 } from 'lucide-react';
import { notify } from '@/lib/notify';
import type { VideoWall } from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { deleteVideoWall, updateVideoWall } from '@/lib/video-walls-api';
import { cn, formatErrorMessage } from '@/lib/utils';

interface VideoWallActionsMenuProps {
  layout: VideoWall;
  /** Called after a successful delete so the list can drop the item. */
  onDeleted: (id: string) => void;
  /** Called after a successful rename so the list can refresh the item. */
  onUpdated: (layout: VideoWall) => void;
}

/**
 * Per-item Rename / Delete menu for a VideoWall, shared by the Icons-view
 * card and the Details-view row so the affordance is identical in both
 * (Rule 14 — one implementation, two consumers). Mirrors the
 * `CompositionActionsMenu` pattern: a hover/focus-revealed MoreVertical
 * kebab with a click-away backdrop, an inline rename dialog, `useConfirm`
 * for the destructive delete (red `destructive` confirm button), and
 * sonner toasts. Delete is styled with the `status-error` destructive
 * token pair, same as every other collection kebab.
 *
 * Both consumers wrap a navigating `Link`, so every click inside the menu
 * prevents default and stops propagation.
 */
export function VideoWallActionsMenu({
  layout,
  onDeleted,
  onUpdated,
}: VideoWallActionsMenuProps): JSX.Element {
  const t = useTranslations('videoWalls.card');
  const tCommon = useTranslations('common');
  const { confirm, confirmElement } = useConfirm();

  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [renameOpen, setRenameOpen] = useState<boolean>(false);
  const [renameValue, setRenameValue] = useState<string>(layout.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const openRename = (): void => {
    setMenuOpen(false);
    setRenameValue(layout.name);
    setRenameError(null);
    setRenameOpen(true);
  };

  const submitRename = async (): Promise<void> => {
    const trimmed = renameValue.trim();
    if (trimmed.length === 0) {
      setRenameError(t('renameRequired'));
      return;
    }
    if (trimmed.length > 255) {
      setRenameError(t('renameMax'));
      return;
    }
    if (trimmed === layout.name) {
      setRenameOpen(false);
      return;
    }
    setBusy(true);
    setRenameError(null);
    try {
      const updated = await updateVideoWall(layout.id, { name: trimmed });
      onUpdated(updated);
      notify.success(t('renameSuccess', { name: updated.name }));
      setRenameOpen(false);
    } catch (error: unknown) {
      setRenameError(formatErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    setMenuOpen(false);
    const ok = await confirm({
      title: t('deleteTitle'),
      body: t('deleteBody', { name: layout.name }),
      confirmLabel: tCommon('delete'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteVideoWall(layout.id);
      onDeleted(layout.id);
      notify.success(t('deleteSuccess', { name: layout.name }));
    } catch (error: unknown) {
      notify.error(t('deleteFailure', { error: formatErrorMessage(error) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        data-testid="layout-card-menu-button"
        aria-label={t('menuAria', { name: layout.name })}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={busy}
        onClick={(e) => {
          // Consumers wrap a navigating Link; never let the menu toggle
          // trigger that navigation.
          e.preventDefault();
          e.stopPropagation();
          setMenuOpen((open) => !open);
        }}
        className={cn(
          'flex h-7 w-7 items-center justify-center rounded-md bg-bg-secondary/90 text-text-secondary backdrop-blur transition-opacity max-lg:h-11 max-lg:w-11',
          'hover:bg-bg-tertiary hover:text-text-primary',
          'focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
          'disabled:cursor-not-allowed disabled:opacity-50',
          menuOpen
            ? 'opacity-100'
            : 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100',
        )}
      >
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <MoreVertical className="h-4 w-4" aria-hidden />
        )}
      </button>

      {menuOpen && (
        <>
          {/* Click-away backdrop. */}
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            className="fixed inset-0 z-10 cursor-default"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenuOpen(false);
            }}
          />
          <div
            role="menu"
            data-testid="layout-card-menu"
            className="absolute right-0 z-20 mt-1 w-40 overflow-hidden rounded-md border border-border bg-bg-secondary py-1 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              data-testid="layout-card-rename"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openRename();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              {t('rename')}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="layout-card-delete"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleDelete();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-status-error transition-colors hover:bg-status-error/10"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              {t('delete')}
            </button>
          </div>
        </>
      )}

      <Dialog
        open={renameOpen}
        onOpenChange={(open) => {
          if (!busy) setRenameOpen(open);
        }}
      >
        <DialogContent className="max-w-md" data-testid="layout-rename-dialog">
          <DialogHeader>
            <DialogTitle>{t('renameTitle')}</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitRename();
            }}
            className="space-y-3"
            noValidate
          >
            <Input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              placeholder={t('renamePlaceholder')}
              autoFocus
              maxLength={255}
              error={Boolean(renameError)}
              data-testid="layout-rename-input"
              aria-label={t('renameTitle')}
            />
            {renameError && (
              <p className="text-xs text-status-error" data-testid="layout-rename-error">
                {renameError}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setRenameOpen(false)}
                disabled={busy}
              >
                {tCommon('cancel')}
              </Button>
              <Button type="submit" disabled={busy} data-testid="layout-rename-submit">
                {busy ? tCommon('saving') : tCommon('save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {confirmElement}
    </div>
  );
}
