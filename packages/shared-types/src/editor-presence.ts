/**
 * Phase 6c — editor presence / external-update awareness.
 *
 * When a Design / Composition is mutated, the API broadcasts a typed
 * `entity:updated` event on the `/dashboard` Socket.IO namespace to every
 * authenticated client in the editing user's organization room
 * (`orgStatusRoom(orgId)`). Open editors (the composer, the designer)
 * subscribe via `useEntityBinding(kind, id)` and react when the entity they
 * reference changed elsewhere: a non-blocking toast plus a live refresh of the
 * affected placement preview.
 *
 * Gated server-side behind the `REALTIME_LIVE_BINDING` flag (default off), so
 * the event is inert in any environment that has not opted in — identical to
 * the rest of the Phase 6 live-binding stack.
 *
 * Media is intentionally excluded for now: media assets are effectively
 * immutable and the only genuine content change happens in the processing
 * worker, which cannot reach the gateway without a module cycle. The `kind`
 * union still admits `'media'` so a future worker-side Redis fan-out can emit
 * it without a contract change.
 */

/** Entity kinds an open editor can subscribe to for external-update awareness. */
export type EditorEntityKind = 'design' | 'composition' | 'media';

/** Who triggered the mutation. `null` for system / worker-origin changes. */
export interface EditorEntityActor {
  userId: string;
  /** Best-effort display name resolved server-side; falls back to a generic label. */
  name: string;
}

/**
 * Payload of the `'entity:updated'` event on the `/dashboard` namespace.
 * Broadcast org-wide; the client filters by the (kind, id) pairs its open
 * editors currently reference.
 */
export interface EditorEntityUpdate {
  kind: EditorEntityKind;
  id: string;
  /** The user who triggered the change, or null when system-originated. */
  actor: EditorEntityActor | null;
  /** ISO-8601 server timestamp of the mutation. */
  at: string;
}

/** Socket.IO event name for {@link EditorEntityUpdate} on the `/dashboard` namespace. */
export const EDITOR_ENTITY_UPDATED_EVENT = 'entity:updated' as const;
