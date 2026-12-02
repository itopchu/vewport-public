'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentPublicationDecisionKind, AgentPublicationDecisionReceipt, AgentPublicationDecisionState, DecideAgentPublicationRequest } from '@vewport/shared-types';
import { ApiError, decideRestore, getRestoreDecision, getRestoreReview, type ApiAuthContext } from '@/lib/api-client';
import { decidePublication, getPublicationDecision, getPublicationReview } from '@/lib/agent-publication-api';
import { useAuthStore } from '@/stores/authStore';

interface PendingDecision extends DecideAgentPublicationRequest { expiresAt: string }
interface Submission {
  request: PendingDecision;
  auth: ApiAuthContext;
  storageKey: string;
  scope: string;
  planId: string;
  queryKey: readonly string[];
  decide: typeof decidePublication;
}
interface ReviewTransport<Review extends { expiresAt: string }> {
  read: (id: string, auth: ApiAuthContext) => Promise<Review>;
  decision: (id: string, auth: ApiAuthContext) => Promise<AgentPublicationDecisionState>;
  decide: (id: string, input: DecideAgentPublicationRequest, auth: ApiAuthContext) => Promise<AgentPublicationDecisionReceipt>;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function restorePending(stored: string | null): PendingDecision | null {
  if (!stored || stored.length > 2048) return null;
  const value: unknown = JSON.parse(stored);
  if (!value || typeof value !== 'object'
    || !('clientNonce' in value) || typeof value.clientNonce !== 'string' || !uuid.test(value.clientNonce)
    || !('decision' in value) || (value.decision !== 'approved' && value.decision !== 'rejected')
    || !('expectedDecisionId' in value) || (value.expectedDecisionId !== null && (typeof value.expectedDecisionId !== 'string' || !uuid.test(value.expectedDecisionId)))
    || !('expiresAt' in value) || typeof value.expiresAt !== 'string' || !(Date.parse(value.expiresAt) > Date.now())) return null;
  return { clientNonce: value.clientNonce, decision: value.decision, expectedDecisionId: value.expectedDecisionId, expiresAt: value.expiresAt };
}

export function usePublicationReview(id: string) {
  return useReviewDecision(id, 'publication', { read: getPublicationReview, decision: getPublicationDecision, decide: decidePublication });
}

export function useRestoreReview(id: string) {
  return useReviewDecision(id, 'restore', { read: getRestoreReview, decision: getRestoreDecision, decide: decideRestore });
}

function useReviewDecision<Review extends { expiresAt: string }>(id: string, kind: 'publication' | 'restore', transport: ReviewTransport<Review>) {
  const organizationId = useAuthStore(state => state.activeOrgId) ?? '';
  const userId = useAuthStore(state => state.user?.id) ?? '';
  const enabled = Boolean(organizationId && userId && id && (kind === 'publication' || uuid.test(id)));
  const auth: ApiAuthContext = { organizationId, userId };
  const journalScope = `${organizationId}:${userId}:${id}`;
  const scope = `${kind}:${journalScope}`;
  const storageKey = `vewport:${kind}-decision:${journalScope}`;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const queryClient = useQueryClient();
  const pendingRef = useRef<PendingDecision | null>(null);
  const [pending, setPending] = useState<PendingDecision | null>(null);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [localError, setLocalError] = useState<Error | null>(null);
  const key = [`${kind}-review`, organizationId, userId, id] as const;
  const reviewQuery = useQuery({ queryKey: key, enabled, queryFn: () => transport.read(id, auth), staleTime: 0 });
  const decisionQuery = useQuery({ queryKey: [...key, 'decision'], enabled, queryFn: () => transport.decision(id, auth), staleTime: 0 });

  const ownsSubmission = (submission: Submission): boolean => {
    const current = useAuthStore.getState();
    return currentScope.current === submission.scope && current.activeOrgId === submission.auth.organizationId && current.user?.id === submission.auth.userId;
  };
  const clearPending = (submission: Submission) => {
    if (!ownsSubmission(submission) || pendingRef.current?.clientNonce !== submission.request.clientNonce) return;
    pendingRef.current = null;
    setPending(null);
    try {
      const stored = restorePending(sessionStorage.getItem(submission.storageKey));
      if (stored?.clientNonce === submission.request.clientNonce) sessionStorage.removeItem(submission.storageKey);
    } catch { setStorageUnavailable(true); }
  };
  const mutation = useMutation({
    mutationFn: (submission: Submission) => submission.decide(submission.planId, {
      decision: submission.request.decision, clientNonce: submission.request.clientNonce, expectedDecisionId: submission.request.expectedDecisionId,
    }, submission.auth),
    retry: false,
    onSuccess: (_receipt, submission) => {
      if (!ownsSubmission(submission)) return;
      clearPending(submission);
      void queryClient.invalidateQueries({ queryKey: submission.queryKey });
    },
    onError: (error, submission) => {
      if (!ownsSubmission(submission)) return;
      if (error instanceof ApiError && [400, 401, 403, 404, 409, 410, 429].includes(error.status)) clearPending(submission);
      void queryClient.invalidateQueries({ queryKey: submission.queryKey });
    },
  });
  const resetMutation = mutation.reset;
  useEffect(() => {
    pendingRef.current = null;
    setPending(null);
    setStorageUnavailable(false);
    setLocalError(null);
    resetMutation();
    if (!enabled) return;
    try {
      const stored = sessionStorage.getItem(storageKey);
      const restored = restorePending(stored);
      if (restored) { pendingRef.current = restored; setPending(restored); }
      else if (stored) sessionStorage.removeItem(storageKey);
    } catch { setStorageUnavailable(true); }
  }, [enabled, storageKey, resetMutation]);

  const submissionFor = (request: PendingDecision): Submission => ({ request, auth, scope, storageKey, planId: id, queryKey: key, decide: transport.decide });
  const submitDecision = (decision: AgentPublicationDecisionKind) => {
    if (!enabled || mutation.isPending || pendingRef.current || storageUnavailable || !reviewQuery.data || !decisionQuery.data
      || reviewQuery.isFetching || decisionQuery.isFetching || reviewQuery.isError || decisionQuery.isError
      || !(Date.parse(reviewQuery.data.expiresAt) > Date.now())) return;
    const current = decisionQuery.data.current;
    if (current?.decision === decision && (decision === 'rejected' || Date.parse(current.expiresAt) > Date.now())) return;
    let request: PendingDecision;
    try {
      request = { clientNonce: crypto.randomUUID(), decision, expectedDecisionId: current?.id ?? null, expiresAt: reviewQuery.data.expiresAt };
      // Journal before sending so an uncertain reply can only retry this identity.
      sessionStorage.setItem(storageKey, JSON.stringify(request));
    } catch {
      setStorageUnavailable(true);
      setLocalError(new Error('This browser could not retain the decision retry identity.'));
      return;
    }
    pendingRef.current = request;
    setPending(request);
    setLocalError(null);
    mutation.mutate(submissionFor(request));
  };
  const retryPending = () => {
    if (enabled && pendingRef.current && !mutation.isPending) mutation.mutate(submissionFor(pendingRef.current));
  };
  const refresh = () => { void reviewQuery.refetch(); void decisionQuery.refetch(); };
  return { reviewQuery, decisionQuery, submitDecision, retryPending, refresh, isSubmitting: mutation.isPending,
    pendingChoice: pending?.decision ?? null, hasUncertainDecision: Boolean(pending && !mutation.isPending),
    error: localError ?? mutation.error, storageUnavailable };
}
