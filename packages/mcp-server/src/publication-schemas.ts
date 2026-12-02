import type { AgentPublicationDecisionState, AgentPublicationPlanSnapshot, AgentRestorePlanSnapshot, ScreenNowPlaying } from '@vewport/shared-types';
import { z } from 'zod';
import { operationIdSchema } from './response-schemas.js';

const iso = z.string().datetime();
const name = z.string().min(1).max(255);
const positiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const index = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const nonnegative = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const nullableId = operationIdSchema.nullable();

export const preparePublicationSchema = z.object({ draftOperationId: operationIdSchema, screenId: operationIdSchema }).strict();
export const prepareRestoreSchema = z.object({ publicationOperationId: operationIdSchema }).strict();
export const executeReviewedSchema = z.object({ operationId: operationIdSchema, approvedDecisionId: operationIdSchema }).strict();
export const reviewDecisionQuerySchema = z.object({ operationId: operationIdSchema, action: z.enum(['publish', 'restore']) }).strict();

const contextSchema = z.object({
  capturedAt: iso,
  target: z.object({ id: operationIdSchema, name, slug: name, width: positiveInteger, height: positiveInteger }).strict(),
  priorAssignment: z.object({ playlistId: nullableId, groupId: nullableId, kioskAppId: nullableId }).strict(),
  effective: z.object({ kind: z.enum(['design', 'playlist', 'livestream', 'videowall', 'sleep']).nullable(),
    referenceId: nullableId, fingerprint: sha256, nextBoundaryAt: iso.nullable() }).strict()
    .refine(value => value.kind !== null || (value.referenceId === null && value.nextBoundaryAt === null))
    .refine(value => value.kind !== 'playlist' || value.referenceId !== null),
}).strict();

function safeReviewUrl(value: string): boolean {
  try {
    const url = new URL(value), loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
      && !url.username && !url.password && !url.search && !url.hash && !value.includes('?') && !value.includes('#');
  } catch { return false; }
}
const reviewUrlSchema = z.string().min(1).max(2048).refine(safeReviewUrl);
const planFields = { id: operationIdSchema, state: z.literal('prepared'), context: contextSchema,
  createdAt: iso, expiresAt: iso, reviewPath: z.string().min(1).max(160), reviewUrl: reviewUrlSchema };
function linksMatch(value: { id: string; reviewPath: string; reviewUrl: string }, restore: boolean): boolean {
  const api = restore ? 'restore-reviews' : 'publication-reviews', dashboard = restore ? 'restores' : 'publications';
  try { return value.reviewPath === '/v1/agent/' + api + '/' + value.id
    && new URL(value.reviewUrl).pathname === '/agent/' + dashboard + '/' + value.id; } catch { return false; }
}
function planDates(value: { createdAt: string; expiresAt: string; context: { capturedAt: string } }): boolean {
  return Date.parse(value.createdAt) < Date.parse(value.expiresAt) && Date.parse(value.context.capturedAt) <= Date.parse(value.createdAt);
}
const publicationPlanSchema = z.object({ ...planFields,
  draft: z.object({ operationId: operationIdSchema, sourceDesignId: operationIdSchema, sha256, expiresAt: iso }).strict(),
}).strict().refine(planDates).refine(value => Date.parse(value.expiresAt) <= Date.parse(value.draft.expiresAt))
  .refine(value => value.id !== value.draft.operationId && linksMatch(value, false));
const restorePlanSchema = z.object({ ...planFields, kind: z.literal('restore'), publicationOperationId: operationIdSchema,
  sourceCommittedAt: iso, restoreTo: z.object({ playlistId: nullableId, playlistName: name.nullable(), mode: z.enum(['playlist', 'inherit']) }).strict()
    .refine(value => value.mode === 'inherit' ? value.playlistId === null && value.playlistName === null : value.playlistId !== null),
}).strict().refine(planDates).refine(value => Date.parse(value.sourceCommittedAt) <= Date.parse(value.createdAt))
  .refine(value => value.id !== value.publicationOperationId && linksMatch(value, true));

export const publicationPlanResponseSchema = z.object({ success: z.literal(true), data: publicationPlanSchema }).strict()
  .transform((value): AgentPublicationPlanSnapshot => value.data);
export const restorePlanResponseSchema = z.object({ success: z.literal(true), data: restorePlanSchema }).strict()
  .transform((value): AgentRestorePlanSnapshot => value.data);

const decisionSchema = z.object({ id: operationIdSchema, planId: operationIdSchema, decision: z.enum(['approved', 'rejected']),
  sequence: z.number().int().min(1).max(256), reviewerUserId: operationIdSchema, createdAt: iso, expiresAt: iso,
}).strict().refine(value => Date.parse(value.createdAt) < Date.parse(value.expiresAt))
  .refine(value => value.sequence !== 256 || value.decision === 'rejected');
export const reviewDecisionResponseSchema = z.object({ success: z.literal(true), data: z.object({ planId: operationIdSchema,
  current: decisionSchema.nullable() }).strict().refine(value => value.current === null || value.current.planId === value.planId),
}).strict().transform((value): AgentPublicationDecisionState => value.data);

const nowPlayingSchema = z.object({ source: z.enum(['emergency-override', 'schedule', 'playlist', 'design', 'livestream', 'videowall', 'sleep', 'none']),
  playlistId: nullableId, playlistName: name.nullable(), totalItems: index, currentItemIndex: index.nullable(),
  currentCompositionId: nullableId, currentCompositionName: name.nullable(), advanceAt: iso.nullable(),
  emergencyOverrideUrl: z.string().max(8192).nullable(), activeScheduleId: nullableId, activeScheduleName: name.nullable(),
  playhead: z.object({ itemIndex: index, positionSec: nonnegative, durationSec: nonnegative.nullable(), reportedAt: iso }).strict()
    .refine(value => value.durationSec === null || value.positionSec <= value.durationSec).nullable(),
}).strict().refine(value => value.currentItemIndex === null || value.currentItemIndex < value.totalItems)
  .refine(value => value.playhead === null || ((value.source === 'playlist' || value.source === 'schedule')
    && value.playlistId !== null && value.currentCompositionId !== null && value.totalItems > 0
    && value.playhead.itemIndex === value.currentItemIndex && value.playhead.itemIndex < value.totalItems));

/** Keep server-stamped telemetry; remove the raw takeover URL before tool output. */
export const screenNowPlayingResponseSchema = z.object({ success: z.literal(true), data: nowPlayingSchema }).strict()
  .transform(({ data }): Omit<ScreenNowPlaying, 'emergencyOverrideUrl'> => {
    const { emergencyOverrideUrl, ...safe } = data; void emergencyOverrideUrl; return safe;
  });
