'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Copy, Loader2, MoreVertical, Trash2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import type { Composition } from '@vewport/shared-types';
import { useUndoableAction } from '@/hooks/useUndoableAction';
import { compositionsKeys } from '@/hooks/useCompositions';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';
import {
  deleteComposition,
  duplicateComposition,
} from '@/lib/compositions-api';
import { useCompositionsStore } from '@/stores/compositionsStore';
import { useAuthStore } from '@/stores/authStore';
import { cn, formatErrorMessage } from '@/lib/utils';

/**
 * Per-item Duplicate / Delete menu for a Composition, shared by the
 * Icons-view card and the Details-view row so the affordance is
 * identical in both. Mirrors the `VideoWallCard` action-menu pattern for
 * the hover/focus-revealed MoreVertical kebab with a click-away backdrop
 * and sonner toasts.
 *
 * Delete is undoable (Phase 4 #3, ADR 191) rather than confirm-gated: the
 * row drops out of `compositionsStore` (the list's source of truth, see
 * `useCompositions.ts`) the instant the operator clicks Delete, a 6s toast
 * offers Undo, and the real DELETE only fires once that window lapses —
 * this is a reversible content-library item, not an irreversible/
 * heavyweight action, so undo replaces the confirm dialog per
 * `docs/UI_DESIGN_SYSTEM.md` §5.6.
 *
 * The 409 `COMPOSITION_IN_USE` response (composition referenced by one or
 * more playlists) can now only surface AFTER the undo window has already
 * lapsed — `onCommitError` restores the row and reconciles from server
 * truth; see the generic-vs-specific-message tradeoff noted on `handleDelete`.
 */
interface CompositionActionsMenuProps {
  composition: Composition;
}

export function CompositionActionsMenu({
  composition,
}: CompositionActionsMenuProps): JSX.Element {
  const t = useTranslations('compositions.card');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const { run: runUndoableDelete } = useUndoableAction();

  const upsertComposition = useCompositionsStore((s) => s.upsertComposition);
  const removeComposition = useCompositionsStore((s) => s.removeComposition);

  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);

  const handleDuplicate = async (): Promise<void> => {
    setMenuOpen(false);
    setBusy(true);
    try {
      const copy = await duplicateComposition(composition.id);
      upsertComposition(copy);
      notify.success(t('duplicateSuccess', { name: copy.name }));
      router.push(`/compositions/${copy.id}`);
    } catch (error: unknown) {
      notify.error(
        t('duplicateFailure', { error: formatErrorMessage(error) }),
      );
    } finally {
      setBusy(false);
    }
  };

  // Phase 4 #3 (ADR 191): undo replaces the confirm dialog — `apply` drops
  // the row from `compositionsStore` (the list's rendered source, see
  // `useCompositions.ts`) the instant the operator clicks Delete; `commit`
  // fires the real DELETE only once the 6s undo window lapses (or
  // immediately on unmount/tab-close). NOTE: the 409 COMPOSITION_IN_USE
  // count-specific toast (`deleteInUse`) that used to fire synchronously
  // under the confirm flow no longer applies here — a delayed failure
  // (including "became in-use during the undo window") surfaces the
  // hook's generic restoring message instead, since the hook fires exactly
  // one error toast per failed commit.
  const handleDelete = (): void => {
    setMenuOpen(false);
    runUndoableDelete({
      id: composition.id,
      apply: () => removeComposition(composition.id),
      restore: () => upsertComposition(composition),
      commit: async () => {
        await deleteComposition(composition.id);
        useWorkflowProgressStore.getState().bumpGeneration();
        void queryClient.invalidateQueries({ queryKey: compositionsKeys.all(activeOrgId) });
      },
      message: t('deleteSuccess', { name: composition.name }),
      undoLabel: tCommon('undo'),
      errorMessage: t('deleteRestoreFailed', { name: composition.name }),
      onCommitError: () => {
        upsertComposition(composition);
        void queryClient.invalidateQueries({ queryKey: compositionsKeys.all(activeOrgId) });
      },
    });
  };

  return (
    <div className="relative">
      <button
        type="button"
        data-testid="composition-menu-button"
        aria-label={t('menuAria', { name: composition.name })}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={busy}
        onClick={(e) => {
          // The card/row wraps a navigating Link; never let the menu
          // toggle trigger that navigation.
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
            data-testid="composition-menu"
            className="absolute right-0 z-20 mt-1 w-40 overflow-hidden rounded-md border border-border bg-bg-secondary py-1 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              data-testid="composition-menu-duplicate"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleDuplicate();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {t('duplicate')}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="composition-menu-delete"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleDelete();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-status-error transition-colors hover:bg-status-error/10"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              {t('delete')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
