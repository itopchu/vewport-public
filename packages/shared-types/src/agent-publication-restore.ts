import { serializeAgentPublicationContext } from './agent-publication-plan';
import type { AgentPublicationContext } from './agent-publication-plan';
import type { PublicationRevisionRef } from './publication-revision';

export interface PrepareAgentRestoreRequest {
  publicationOperationId: string;
}

/** Bound to a separately reserved restore operation, never the publish nonce. */
export function serializeAgentRestoreRequest(input: PrepareAgentRestoreRequest): string {
  return JSON.stringify({ format: 1, action: 'restore', input: {
    publicationOperationId: input.publicationOperationId.toLowerCase(),
  } });
}

/** Private persisted recovery input derived from the original publication commit. */
export interface AgentPublicationRestoreData {
  publicationOperationId: string;
  sourceCommitSha256: string;
  sourceCommittedAt: string;
  destination: {
    playlistId: string | null;
    playlistName: string | null;
    mode: 'playlist' | 'inherit';
  };
}

/** Fresh preparation describes an assignment restore; it carries no consent. */
export interface AgentRestorePlanSnapshot {
  id: string;
  kind: 'restore';
  state: 'prepared';
  publicationOperationId: string;
  sourceCommittedAt: string;
  context: Omit<AgentPublicationContext, 'revisions'>;
  restoreTo: AgentPublicationRestoreData['destination'];
  createdAt: string;
  expiresAt: string;
  reviewPath: string;
  reviewUrl: string;
}

/** Restore review contains the exact destination, without a design-draft body. */
export type AgentRestorePlanReview = AgentRestorePlanSnapshot;

/** Explicit canonical fields exclude capture time and unintended extra properties. */
export function serializeAgentRestoreContext(context: AgentPublicationContext, restore: AgentPublicationRestoreData): string {
  return JSON.stringify({
    format: 1,
    context: serializeAgentPublicationContext(context),
    restore: {
      publicationOperationId: restore.publicationOperationId,
      sourceCommitSha256: restore.sourceCommitSha256,
      sourceCommittedAt: restore.sourceCommittedAt,
      destination: {
        playlistId: restore.destination.playlistId,
        playlistName: restore.destination.playlistName,
        mode: restore.destination.mode,
      },
    },
  });
}

export interface AgentRestoreOperationResult {
  kind: 'restore';
  restore: {
    state: 'committed';
    planId: string;
    approvedDecisionId: string;
    publicationOperationId: string;
    screenId: string;
    playlistId: string | null;
    deliveryIntentId: string;
    committedAt: string;
  };
}

/** Private post-restore generation fence; never expose its full revision vector. */
export interface AgentRestoreCommitRecord {
  format: 1;
  kind: 'restore';
  planId: string;
  approvedDecisionId: string;
  reviewerUserId: string;
  publicationOperationId: string;
  screenId: string;
  contextSha256: string;
  draftSha256: string;
  priorAssignment: AgentPublicationContext['priorAssignment'];
  restoredAssignment: AgentPublicationContext['priorAssignment'];
  afterRevisions: PublicationRevisionRef[];
  committedAt: string;
}
