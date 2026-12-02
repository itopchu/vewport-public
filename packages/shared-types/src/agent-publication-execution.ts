import type { PublicationRevisionRef } from './publication-revision';

export interface ExecuteAgentPublicationRequest { approvedDecisionId: string }

/** Internal supplied-manager admission; callers must hold the selected wrapper lock. */
export interface AgentPublicationAutoWrapAdmission { expectedCompositionId: string | null }

export type AgentPublicationDeliveryState = 'pending' | 'notified' | 'blocked';
export type AgentPublicationDeliveryReason = 'workspace-unavailable' | 'target-unavailable' | 'relay-unavailable' | 'attempt-limit';

/** Notification acknowledgement is distinct from player rendering or observation. */
export interface AgentPublicationDeliverySnapshot {
  state: AgentPublicationDeliveryState;
  attempts: number;
  nextAttemptAt: string;
  notifiedAt: string | null;
  lastReason: AgentPublicationDeliveryReason | null;
}

export interface AgentPublicationOperationResult {
  kind: 'publication';
  publication: {
    state: 'committed';
    planId: string;
    approvedDecisionId: string;
    screenId: string;
    playlistId: string;
    compositionId: string;
    designId: string;
    deliveryIntentId: string;
    committedAt: string;
  };
}

/** API persistence only. The private revision vector is never returned in a receipt. */
export interface AgentPublicationCommitRecord {
  format: 1;
  kind?: 'publication';
  planId: string;
  approvedDecisionId: string;
  reviewerUserId: string;
  screenId: string;
  designId: string;
  playlistId: string;
  compositionId: string;
  contextSha256: string;
  draftSha256: string;
  priorAssignment: { playlistId: string | null; groupId: string | null; kioskAppId: string | null };
  afterRevisions: PublicationRevisionRef[];
  committedAt: string;
}
