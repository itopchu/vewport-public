'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { LayoutTemplate, Loader2, MoreVertical, Trash2 } from 'lucide-react';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import type { Design, DesignsListPage } from '@vewport/shared-types';
import { CreateTemplateDialog } from '@/components/templates/CreateTemplateDialog';
import { designsKeys, useDeleteDesign } from '@/hooks/useDesigns';
import {
  patchQueriesByPrefix,
  removeFromInfinitePages,
  restoreOptimisticSnapshot,
  type PrefixQuerySnapshot,
} from '@/hooks/useOptimisticListMutation';
import { useUndoableAction } from '@/hooks/useUndoableAction';
import { useAuthStore } from '@/stores/authStore';
import { cn } from '@/lib/utils';

interface DesignActionsMenuProps {
  design: Design;
}

/**
 * Per-item "Save as template" / Delete menu for a Design, shared by the
 * Icons-view card and the Details-view row so the affordance is identical
 * in both (Rule 14 — one implementation, two consumers). Mirrors the
 * `VideoWallActionsMenu` pattern: a hover/focus-revealed MoreVertical
 * kebab with a click-away backdrop and sonner toasts.
 *
 * "Save as template" opens the existing {@link CreateTemplateDialog}
 * pre-seeded with this design (`initialDesignId`) — the same dialog the
 * Templates page uses, so behaviour and validation are identical.
 *
 * Delete is undoable (Phase 4 #3, ADR 191) rather than confirm-gated: the
 * row drops out of EVERY cached status-tab list query the instant the
 * operator clicks Delete (`patchQueriesByPrefix` over
 * `designsKeys.listAll`, mirroring what `useDeleteDesign`'s own prefix
 * mutation would do — just fired eagerly instead of behind the network
 * call), a 6s toast offers Undo, and the real DELETE only fires once that
 * window lapses (or immediately on unmount/tab-close).
 *
 * Both consumers wrap a navigating `Link`, so every click inside the menu
 * prevents default and stops propagation. The dialogs render through
 * Radix portals and escape the Link.
 */
export function DesignActionsMenu({
  design,
}: DesignActionsMenuProps): JSX.Element {
  const t = useTranslations('designs.menu');
  const tTemplates = useTranslations('templates');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const { run: runUndoableDelete } = useUndoableAction();
  const deleteMut = useDeleteDesign();

  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [templateOpen, setTemplateOpen] = useState<boolean>(false);

  const busy = deleteMut.isPending;

  const openSaveAsTemplate = (): void => {
    setMenuOpen(false);
    setTemplateOpen(true);
  };

  const handleDelete = (): void => {
    setMenuOpen(false);
    const listPrefix = designsKeys.listAll(activeOrgId);
    // Captured per-call (not a ref) so concurrent deletes of different
    // rows inside the same undo window each keep their own snapshot.
    let snapshot: PrefixQuerySnapshot<InfiniteData<DesignsListPage>> = [];
    runUndoableDelete({
      id: design.id,
      apply: () => {
        snapshot = patchQueriesByPrefix<InfiniteData<DesignsListPage>, string>(
          queryClient,
          listPrefix,
          (data, id) => removeFromInfinitePages<Design, DesignsListPage>(id, data),
          design.id,
        );
      },
      restore: () => restoreOptimisticSnapshot(queryClient, snapshot),
      commit: () => deleteMut.mutateAsync(design.id),
      message: t('deleteSuccess', { name: design.name }),
      undoLabel: tCommon('undo'),
      errorMessage: t('deleteRestoreFailed', { name: design.name }),
      onCommitError: () => {
        // The delayed DELETE failed after the toast was already gone —
        // reconcile from server truth rather than a stale client snapshot.
        void queryClient.invalidateQueries({ queryKey: designsKeys.all(activeOrgId) });
      },
    });
  };

  return (
    <div className="relative">
      <button
        type="button"
        data-testid="design-card-menu-button"
        aria-label={t('aria', { name: design.name })}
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
            data-testid="design-card-menu"
            className="absolute right-0 z-20 mt-1 w-44 overflow-hidden rounded-md border border-border bg-bg-secondary py-1 shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              data-testid="design-card-save-template"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openSaveAsTemplate();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
            >
              <LayoutTemplate className="h-3.5 w-3.5" aria-hidden />
              {t('saveAsTemplate')}
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="design-card-delete"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleDelete();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-[color:var(--tone-error-fg)] transition-colors hover:bg-[color:var(--tone-error-bg)] focus-visible:bg-[color:var(--tone-error-bg)] focus-visible:outline-none"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              {t('delete')}
            </button>
          </div>
        </>
      )}

      {templateOpen && (
        <CreateTemplateDialog
          initialDesignId={design.id}
          onClose={() => setTemplateOpen(false)}
          onCreated={(tpl) => {
            setTemplateOpen(false);
            notify.success(tTemplates('toasts.created', { name: tpl.name }));
          }}
        />
      )}
    </div>
  );
}
