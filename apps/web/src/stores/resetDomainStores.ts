'use client';

import { useAnalyticsStore } from '@/stores/analyticsStore';
import { useApiKeysStore } from '@/stores/apiKeysStore';
import { useBillingStore } from '@/stores/billingStore';
import { useBulkSelectionStore } from '@/stores/bulkSelectionStore';
import { useCompositionsStore } from '@/stores/compositionsStore';
import { useDesignsStore } from '@/stores/designsStore';
import { useEditorPresenceStore } from '@/stores/editorPresenceStore';
import { useLivePreviewPresenceStore } from '@/stores/livePreviewPresenceStore';
import { useMediaStore } from '@/stores/mediaStore';
import { usePlaylistsStore } from '@/stores/playlistsStore';
import { useSchedulesStore } from '@/stores/schedulesStore';
import { useScreensStore } from '@/stores/screensStore';
import { useTemplatesStore } from '@/stores/templatesStore';
import { useWebhooksStore } from '@/stores/webhooksStore';
import { useWorkflowProgressStore } from '@/stores/workflowProgressStore';

/**
 * Wipe every Zustand store that caches ORG-SCOPED content back to its empty
 * initial state.
 *
 * Why: the domain stores (designs, media, screens, …) are in-memory caches
 * keyed by entity id, populated by the active org's API responses. They are
 * intentionally NOT persisted to localStorage, but they DO survive an org
 * switch because the store instances are module singletons that outlive any
 * route. Without an explicit reset, switching `activeOrgId` would leave the
 * previous org's rows resident in the maps, and a list/detail screen could
 * paint them for a frame (or indefinitely, if a refetch failed) before the
 * new org's data arrived — a cross-tenant content leak in the UI.
 *
 * This is the synchronous half of the org-switch flush. The caller pairs it
 * with `queryClient.clear()` (drops the TanStack Query cache) and a remount
 * of the dashboard subtree (forces a clean refetch), so no foreign-org
 * content can ever flash after a switch.
 *
 * Excluded on purpose:
 *  - `authStore` / `uiStore` — auth + chrome preferences are user-scoped, not
 *    org-scoped, and survive a switch by design.
 *  - `breadcrumbStore` — cosmetic label, overwritten on the next navigation.
 *  - The editor working stores (`designerStore`, `compositionEditorStore`,
 *    `videoWallEditorStore`) — these belong to a single open editor route that
 *    unmounts (and thus resets) when the dashboard subtree remounts.
 *
 * Safe to call when no data is loaded: every underlying action is a no-op
 * (or a cheap identity set) on already-empty state.
 */
export function resetDomainStores(): void {
  useDesignsStore.getState().reset();
  useMediaStore.getState().reset();
  useScreensStore.getState().reset();
  usePlaylistsStore.getState().reset();
  useCompositionsStore.getState().reset();
  useSchedulesStore.getState().reset();
  useTemplatesStore.getState().reset();
  useWebhooksStore.getState().reset();
  useApiKeysStore.getState().reset();
  useAnalyticsStore.getState().reset();
  useWorkflowProgressStore.getState().reset();

  // Live-socket presence maps are keyed by entity ids that belong to the
  // previous org; clear them so a stale "LIVE" pill or external-edit toast
  // can't bleed across the switch. The /dashboard socket re-emits current
  // state for the new org on its next message.
  useLivePreviewPresenceStore.getState().clearAll();
  useEditorPresenceStore.getState().clearAll();

  // Drop any cross-resource bulk selection so a checked id from the old org
  // can't survive into the new org's action bar.
  useBulkSelectionStore.getState().clearAll();

  // Billing subscription + any open upgrade prompt are org-scoped.
  const billing = useBillingStore.getState();
  billing.setSubscription(null);
  billing.dismissUpgradePrompt();
  billing.setSuggestedPlan(null);
}
