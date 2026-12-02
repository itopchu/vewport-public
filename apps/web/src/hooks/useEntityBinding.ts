'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import type {
  EditorEntityKind,
  EditorEntityUpdate,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { useEntityUpdate } from '@/stores/editorPresenceStore';

export interface UseEntityBindingOptions {
  /**
   * Called when a NEWER update for this entity arrives — including the current
   * user's own edit from another tab. Use it to re-resolve a preview (refetch
   * the changed id) so the editor always reflects the latest content. Not
   * called for the first/seed value or stale deliveries.
   */
  onExternalUpdate?: (update: EditorEntityUpdate) => void;
  /**
   * Display name of the entity for the toast (e.g. the placement / design
   * name the editor already knows). Falls back to a generic kind label when
   * absent.
   */
  entityName?: string;
  /** Suppress the toast (caller handles its own messaging). Default false. */
  silent?: boolean;
}

/**
 * i18n message-key fragment under `compositions.editor.editorPresence` for a
 * given entity kind, e.g. `designUpdated`. Media is admitted by the contract
 * but never emitted yet; it shares the generic copy.
 */
function kindToToastKey(kind: EditorEntityKind): string {
  switch (kind) {
    case 'design':
      return 'designUpdated';
    case 'composition':
      return 'compositionUpdated';
    case 'media':
      return 'mediaUpdated';
  }
}

/**
 * Phase 6c — subscribe an open editor to external changes of one entity.
 *
 * Reads this entity's latest {@link EditorEntityUpdate} from
 * `editorPresenceStore`. When a strictly-newer update arrives (compared by
 * `at`) it calls `onExternalUpdate` so the editor can re-resolve its preview —
 * for ANY author, including the current user editing in another tab. It also
 * fires a non-blocking toast, but ONLY when the change came from a known other
 * user (your own cross-tab edits and unattributable system changes refresh
 * silently). The FIRST value observed is treated as a seed (the entity's
 * current state at mount) and never reacts, so an editor opened after some
 * prior edit doesn't immediately nag.
 *
 * Stale / duplicate deliveries are ignored. `id === null` disables the
 * binding entirely.
 *
 * Browser-only (toast + store) — `'use client'` is mandatory at any call site.
 */
export function useEntityBinding(
  kind: EditorEntityKind,
  id: string | null,
  opts?: UseEntityBindingOptions,
): EditorEntityUpdate | null {
  const t = useTranslations('compositions.editor.editorPresence');
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const update = useEntityUpdate(kind, id);

  // Last `at` we have already reacted to (or seeded from). Reset whenever the
  // bound entity changes so switching the referenced id re-seeds cleanly.
  const lastSeenAt = useRef<string | null>(null);
  // Keep the latest callbacks/labels in refs so the reaction effect depends
  // only on the update + identity, never re-firing because a parent passed a
  // new inline closure.
  const onExternalUpdateRef = useRef<UseEntityBindingOptions['onExternalUpdate']>(
    opts?.onExternalUpdate,
  );
  const entityNameRef = useRef<string | undefined>(opts?.entityName);
  const silentRef = useRef<boolean>(opts?.silent ?? false);
  onExternalUpdateRef.current = opts?.onExternalUpdate;
  entityNameRef.current = opts?.entityName;
  silentRef.current = opts?.silent ?? false;

  useEffect(() => {
    // Reset the seed when the bound entity changes; the next observed value
    // for the new entity becomes its seed.
    lastSeenAt.current = null;
  }, [kind, id]);

  useEffect(() => {
    if (!update) return;

    const prevAt = lastSeenAt.current;
    // Seed: first value observed for this entity → adopt without reacting.
    if (prevAt === null) {
      lastSeenAt.current = update.at;
      return;
    }
    // Stale / duplicate: not strictly newer than what we already handled.
    if (Date.parse(update.at) <= Date.parse(prevAt)) {
      return;
    }
    lastSeenAt.current = update.at;

    // Refresh ALWAYS fires for a newer update — the plan deliberately covers
    // "another user OR another tab", and under per-client ownership the
    // dominant case is the same user editing a referenced design in a second
    // tab: their open composer must still re-resolve that placement's preview.
    // The TOAST is the only thing gated on authorship: announce a teammate's
    // change, but stay silent for your own cross-tab edit (still attributed to
    // your userId) and for system/worker-origin changes (null actor, which we
    // cannot attribute). So: refresh on everything newer, toast only when the
    // actor is a known OTHER user.
    const isForeignActor =
      update.actor !== null &&
      (currentUserId === null || update.actor.userId !== currentUserId);

    if (isForeignActor && !silentRef.current) {
      const actorName = update.actor?.name ?? t('someone');
      const entityName = entityNameRef.current ?? t('kind.' + update.kind);
      notify.message(t(kindToToastKey(update.kind), { name: actorName, entity: entityName }));
    }

    onExternalUpdateRef.current?.(update);
  }, [update, currentUserId, t]);

  return update;
}
