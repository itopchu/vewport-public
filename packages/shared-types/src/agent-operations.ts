import type { AgentMediaSummary, AgentRef } from './agent';
import { parseRenderableDesignSpec } from './design-spec';
import type { AgentPublicationDeliverySnapshot, AgentPublicationOperationResult } from './agent-publication-execution';
import type { AgentRestoreOperationResult } from './agent-publication-restore';

export const AGENT_PUBLICATION_REVIEW_REQUIRED = 'AGENT_PUBLICATION_REVIEW_REQUIRED' as const;
export const AGENT_OPERATION_REQUIRED = 'AGENT_OPERATION_REQUIRED' as const;

/** Server-issued identities are reserved before any content or publication work. */
export const AGENT_OPERATION_ACTIONS = ['create_design', 'import_media', 'stage_widget', 'publish', 'restore'] as const;
export type AgentOperationAction = typeof AGENT_OPERATION_ACTIONS[number];

export interface ReserveAgentOperationRequest {
  clientNonce: string;
  action: AgentOperationAction;
  /** SHA-256 of the normalized action-specific request; execution must recheck it. */
  requestFingerprint: string;
}

/** Metadata only: no content, raw credentials, signed approval or execution grant. */
export interface AgentOperationReservation extends ReserveAgentOperationRequest {
  id: string;
  state: 'reserved';
  createdAt: string;
  expiresAt: string;
  /** Nonce lookup/deduplication is bounded by this server-issued retention time. */
  retainedUntil: string;
}

export interface AgentDesignOperationResult { kind: 'design'; design: AgentRef }
export interface AgentMediaOperationResult {
  kind: 'media'; media: AgentMediaSummary; sha256: string; sizeBytes: number;
}
export type AgentOperationResult = AgentDesignOperationResult | AgentMediaOperationResult | AgentPublicationOperationResult | AgentRestoreOperationResult;

/** Stops unfinished execution; existing library content is never removed. Cleanup may still own bytes. */
export interface AgentOperationCancellation extends Omit<AgentOperationReservation, 'state'> {
  state: 'cancelled';
  cancelledAt: string;
  /** Import staging still holds its budget/key. False is not physical deletion acknowledgement. */
  stagingHeld: boolean;
  /** Hint for readback, not a promise that provider I/O or physical deletion has finished. */
  retryAfterSeconds: number;
}

/** Original immutable creation receipt; it does not assert the library item still exists unchanged. */
export type AgentOperationSnapshot = AgentOperationReservation | AgentOperationCancellation | (
  Omit<AgentOperationReservation, 'state' | 'action'> & (
    { action: 'create_design'; state: 'completed'; completedAt: string; result: AgentDesignOperationResult } |
    { action: 'import_media'; state: 'completed'; completedAt: string; result: AgentMediaOperationResult } |
    { action: 'publish'; state: 'completed'; completedAt: string; result: AgentPublicationOperationResult; delivery?: AgentPublicationDeliverySnapshot; retentionHeld?: boolean } |
    { action: 'restore'; state: 'completed'; completedAt: string; result: AgentRestoreOperationResult; delivery?: AgentPublicationDeliverySnapshot; retentionHeld?: boolean } |
    { action: 'import_media'; state: 'processing'; phase: 'downloading' | 'storing'; retryAfterSeconds: number }
  )
);

/** Stable normalized bytes hashed independently by helper and API. No clock or credentials participate. */
export function serializeAgentDesignRequest(input: unknown): string {
  return JSON.stringify({ format: 1, action: 'create_design', input: parseRenderableDesignSpec(input) });
}
