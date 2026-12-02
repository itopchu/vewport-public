import type { AgentDesignDraftBody } from './agent-design-draft';
import type { PublicationRevisionRef } from './publication-revision';
import type { ScreenContentPayload } from './player-content';

export interface PrepareAgentPublicationRequest {
  draftOperationId: string;
  screenId: string;
}

/** Canonical input bound by the already reserved publish operation. */
export function serializeAgentPublicationRequest(input: PrepareAgentPublicationRequest): string {
  return JSON.stringify({ format: 1, action: 'publish', input: {
    draftOperationId: input.draftOperationId.toLowerCase(), screenId: input.screenId.toLowerCase(),
  } });
}

export interface AgentPublicationContext {
  capturedAt: string;
  target: { id: string; name: string; slug: string; width: number; height: number };
  priorAssignment: { playlistId: string | null; groupId: string | null; kioskAppId: string | null };
  effective: { kind: ScreenContentPayload['kind'] | null; referenceId: string | null; fingerprint: string; nextBoundaryAt: string | null };
  revisions: PublicationRevisionRef[];
}

/** A prepared request carries no approval or execution authority. */
export interface AgentPublicationPlanSnapshot {
  id: string;
  state: 'prepared';
  draft: { operationId: string; sourceDesignId: string; sha256: string; expiresAt: string };
  context: Omit<AgentPublicationContext, 'revisions'>;
  createdAt: string;
  expiresAt: string;
  /** Authenticated JSON review endpoint; no credential is embedded. */
  reviewPath: string;
  /** Dashboard review page; authentication is required and no credential is embedded. */
  reviewUrl: string;
}

export interface AgentPublicationPlanReview extends AgentPublicationPlanSnapshot {
  body: AgentDesignDraftBody;
}

export type AgentPublicationDecisionKind = 'approved' | 'rejected';

export interface DecideAgentPublicationRequest {
  clientNonce: string;
  decision: AgentPublicationDecisionKind;
  expectedDecisionId: string | null;
}

export interface AgentPublicationDecisionSnapshot {
  id: string;
  planId: string;
  decision: AgentPublicationDecisionKind;
  sequence: number;
  reviewerUserId: string;
  createdAt: string;
  expiresAt: string;
}

export interface AgentPublicationDecisionState {
  planId: string;
  current: AgentPublicationDecisionSnapshot | null;
}

/** Historic retry receipt and current consent are separate: withdrawal never replays approval. */
export interface AgentPublicationDecisionReceipt extends AgentPublicationDecisionState {
  receipt: AgentPublicationDecisionSnapshot;
  currentRequest: boolean;
}

/** Excludes capture time while retaining exact identity, programme and resource generations. */
export function serializeAgentPublicationContext(value: AgentPublicationContext): string {
  return JSON.stringify({
    target: { id: value.target.id, name: value.target.name, slug: value.target.slug, width: value.target.width, height: value.target.height },
    priorAssignment: { playlistId: value.priorAssignment.playlistId, groupId: value.priorAssignment.groupId, kioskAppId: value.priorAssignment.kioskAppId },
    effective: { kind: value.effective.kind, referenceId: value.effective.referenceId, fingerprint: value.effective.fingerprint, nextBoundaryAt: value.effective.nextBoundaryAt },
    revisions: value.revisions.map(row => ({ kind: row.kind, resourceId: row.resourceId, incarnationId: row.incarnationId, revision: row.revision }))
      .sort((left, right) => { const a = left.kind + ':' + left.resourceId, b = right.kind + ':' + right.resourceId; return a < b ? -1 : a > b ? 1 : 0; }),
  });
}
