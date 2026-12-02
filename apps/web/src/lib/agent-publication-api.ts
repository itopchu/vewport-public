import type { AgentPublicationPlanReview, AgentPublicationDecisionState, AgentPublicationDecisionReceipt, DecideAgentPublicationRequest } from '@vewport/shared-types';
import { apiGet, apiPost, type ApiAuthContext } from './api-client';

export function getPublicationReview(id: string, expectedAuthContext: ApiAuthContext): Promise<AgentPublicationPlanReview> {
  return apiGet<AgentPublicationPlanReview>(`/agent/publication-reviews/${encodeURIComponent(id)}`, { expectedAuthContext });
}

export function getPublicationDecision(id: string, expectedAuthContext: ApiAuthContext): Promise<AgentPublicationDecisionState> {
  return apiGet<AgentPublicationDecisionState>(`/agent/publication-reviews/${encodeURIComponent(id)}/decision`, { expectedAuthContext });
}

export function decidePublication(id: string, input: DecideAgentPublicationRequest, expectedAuthContext: ApiAuthContext): Promise<AgentPublicationDecisionReceipt> {
  return apiPost<AgentPublicationDecisionReceipt>(`/agent/publication-reviews/${encodeURIComponent(id)}/decision`, input, { expectedAuthContext });
}
