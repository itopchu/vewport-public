import { MediaType, DESIGN_SPEC_HEX_COLOR, DESIGN_SPEC_LIMITS, AGENT_MEDIA_INPUT_LIMITS } from '@vewport/shared-types';
import { z } from 'zod';
import { AGENT_OPERATION_ACTIONS } from '@vewport/shared-types';

export const operationIdSchema = z.string().uuid().regex(/^[\dA-Fa-f]{8}-[\dA-Fa-f]{4}-4[\dA-Fa-f]{3}-[89aAbB][\dA-Fa-f]{3}-[\dA-Fa-f]{12}$/).transform(value => value.toLowerCase());
export const reserveOperationSchema = z.object({
  clientNonce: operationIdSchema,
  action: z.enum(AGENT_OPERATION_ACTIONS),
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const operationIdentitySchema = reserveOperationSchema.extend({
  id: operationIdSchema,
  createdAt: z.string().datetime(), expiresAt: z.string().datetime(), retainedUntil: z.string().datetime(),
});
const validOperationDates = (value: { createdAt: string; expiresAt: string; retainedUntil: string }): boolean => Date.parse(value.createdAt) < Date.parse(value.expiresAt) && Date.parse(value.expiresAt) <= Date.parse(value.retainedUntil);
export const operationReservationSchema = operationIdentitySchema.extend({ state: z.literal('reserved') }).strict().refine(validOperationDates);
const publicationDeliverySchema = z.object({
  state: z.enum(['pending', 'notified', 'blocked']),
  attempts: z.number().int().min(0).max(100),
  nextAttemptAt: z.string().datetime(),
  notifiedAt: z.string().datetime().nullable(),
  lastReason: z.enum(['workspace-unavailable', 'target-unavailable', 'relay-unavailable', 'attempt-limit']).nullable(),
}).strict().refine(value => (value.state === 'notified') === (value.notifiedAt !== null))
  .refine(value => value.state !== 'notified' || value.lastReason === null);
export const operationSnapshotSchema = z.union([
  operationReservationSchema,
  operationIdentitySchema.extend({ state: z.literal('cancelled'), cancelledAt: z.string().datetime(), stagingHeld: z.boolean(),
    retryAfterSeconds: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict().refine(validOperationDates)
    .refine(value => Date.parse(value.cancelledAt) >= Date.parse(value.createdAt) && Date.parse(value.cancelledAt) < Date.parse(value.retainedUntil))
    .refine(value => value.stagingHeld ? value.action === 'import_media' : value.retryAfterSeconds === 0),
  operationIdentitySchema.extend({
    action: z.literal('create_design'), state: z.literal('completed'), completedAt: z.string().datetime(),
    result: z.object({ kind: z.literal('design'), design: z.object({ id: operationIdSchema, name: z.string().min(1).max(255) }).strict() }).strict(),
  }).strict().refine(validOperationDates).refine(value => Date.parse(value.completedAt) >= Date.parse(value.createdAt) && Date.parse(value.completedAt) <= Date.parse(value.retainedUntil)),
  operationIdentitySchema.extend({
    action: z.literal('import_media'), state: z.literal('completed'), completedAt: z.string().datetime(),
    result: z.object({ kind: z.literal('media'), media: z.object({ id: operationIdSchema, name: z.string().min(1).max(AGENT_MEDIA_INPUT_LIMITS.nameLength),
      mediaType: z.literal(MediaType.IMAGE), width: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), height: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/), sizeBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict(),
  }).strict().refine(validOperationDates).refine(value => Date.parse(value.completedAt) >= Date.parse(value.createdAt) && Date.parse(value.completedAt) <= Date.parse(value.retainedUntil)),
  operationIdentitySchema.extend({
    action: z.literal('publish'), state: z.literal('completed'), completedAt: z.string().datetime(),
    result: z.object({ kind: z.literal('publication'), publication: z.object({
      state: z.literal('committed'), planId: operationIdSchema, approvedDecisionId: operationIdSchema,
      screenId: operationIdSchema, playlistId: operationIdSchema, compositionId: operationIdSchema,
      designId: operationIdSchema, deliveryIntentId: operationIdSchema, committedAt: z.string().datetime(),
    }).strict() }).strict(),
    delivery: publicationDeliverySchema.optional(), retentionHeld: z.boolean().optional(),
  }).strict().refine(validOperationDates)
    .refine(value => Date.parse(value.completedAt) >= Date.parse(value.createdAt) && Date.parse(value.completedAt) <= Date.parse(value.retainedUntil))
    .refine(value => value.result.publication.planId === value.id && value.result.publication.deliveryIntentId === value.id
      && value.result.publication.committedAt === value.completedAt)
    .refine(value => value.delivery === undefined || value.retentionHeld === undefined
      || value.retentionHeld === (value.delivery.state !== 'notified')),
  operationIdentitySchema.extend({
    action: z.literal('restore'), state: z.literal('completed'), completedAt: z.string().datetime(),
    result: z.object({ kind: z.literal('restore'), restore: z.object({
      state: z.literal('committed'), planId: operationIdSchema, approvedDecisionId: operationIdSchema,
      publicationOperationId: operationIdSchema, screenId: operationIdSchema, playlistId: operationIdSchema.nullable(),
      deliveryIntentId: operationIdSchema, committedAt: z.string().datetime(),
    }).strict() }).strict(),
    delivery: publicationDeliverySchema.optional(), retentionHeld: z.boolean().optional(),
  }).strict().refine(validOperationDates)
    .refine(value => Date.parse(value.completedAt) >= Date.parse(value.createdAt) && Date.parse(value.completedAt) <= Date.parse(value.retainedUntil))
    .refine(value => value.result.restore.planId === value.id && value.result.restore.deliveryIntentId === value.id
      && value.result.restore.committedAt === value.completedAt && value.result.restore.publicationOperationId !== value.id)
    .refine(value => value.delivery === undefined || value.retentionHeld === undefined
      || value.retentionHeld === (value.delivery.state !== 'notified')),
  operationIdentitySchema.extend({ action: z.literal('import_media'), state: z.literal('processing'), phase: z.enum(['downloading', 'storing']),
    retryAfterSeconds: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict().refine(validOperationDates),
]);
export const operationReservationResponseSchema = z.object({ success: z.literal(true), data: operationSnapshotSchema }).transform(value => value.data);

const hexColorSchema = z.string().max(32).regex(DESIGN_SPEC_HEX_COLOR);
const blockSchema = z.union([
  z.object({
    type: z.enum(['heading', 'subheading', 'body']),
    text: z.string().min(1).max(DESIGN_SPEC_LIMITS.textLength).refine(text => text.trim().length > 0, 'Text must not be blank'),
    align: z.enum(['left', 'center', 'right']).optional(),
    color: hexColorSchema.optional(),
  }).strict(),
  z.object({ type: z.literal('rect'), color: hexColorSchema, height: z.number().finite().positive().max(DESIGN_SPEC_LIMITS.maxHeight).optional() }).strict(),
]);

export const designSpecSchema = z.object({
  name: z.string().min(1).max(DESIGN_SPEC_LIMITS.nameLength).refine(name => name.trim().length > 0, 'Name must not be blank'),
  width: z.number().int().min(DESIGN_SPEC_LIMITS.minWidth).max(DESIGN_SPEC_LIMITS.maxWidth).optional(),
  height: z.number().int().min(DESIGN_SPEC_LIMITS.minHeight).max(DESIGN_SPEC_LIMITS.maxHeight).optional(),
  background: hexColorSchema.optional(),
  blocks: z.array(blockSchema).min(1).max(DESIGN_SPEC_LIMITS.blockCount),
});

export const mediaImportSchema = z.object({
  url: z.string().min(1).max(AGENT_MEDIA_INPUT_LIMITS.urlLength).trim().url().refine(value => {
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
    } catch { return false; }
  }, 'Use an HTTP(S) URL without embedded credentials'),
  name: z.string().max(AGENT_MEDIA_INPUT_LIMITS.nameLength).trim().min(1).optional(),
}).strict();

export const publishContentSchema = z.object({
  designId: z.string().uuid().optional(), mediaId: z.string().uuid().optional(),
}).strict().refine(value => Number(value.designId !== undefined) + Number(value.mediaId !== undefined) === 1, 'Provide exactly one designId or mediaId');

export const resourceIdSchema = z.string().uuid();

export const screenListQuerySchema = z.object({
  page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
  search: z.string().max(120).optional(),
});

export const mediaListQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
  q: z.string().max(512).optional(),
  mediaType: z.nativeEnum(MediaType).optional(),
});

const screenSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.string(),
  currentPlaylistId: z.string().nullable(),
});

const mediaSchema = z.object({
  id: z.string(),
  name: z.string(),
  mediaType: z.string(),
  width: z.number().finite().nullable(),
  height: z.number().finite().nullable(),
});

export const screenPageResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(screenSchema),
  meta: z.object({
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    total: z.number().int().min(0),
    totalPages: z.number().int().min(0),
  }),
}).transform(({ data, meta }) => ({ data, meta }));

export const mediaPageResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(mediaSchema),
  meta: z.object({
    nextCursor: z.string().min(1).max(512).nullable(),
    hasMore: z.boolean(),
    pageSize: z.number().int().min(1).max(100),
  }).refine((meta) => meta.hasMore === (meta.nextCursor !== null)),
}).transform(({ data, meta }) => ({ data, meta }));

export const screenResponseSchema = z.object({
  success: z.literal(true), data: screenSchema,
}).transform(({ data }) => data);

export const mediaResponseSchema = z.object({
  success: z.literal(true), data: mediaSchema,
}).transform(({ data }) => data);

export const refResponseSchema = z.object({
  success: z.literal(true), data: z.object({ id: z.string(), name: z.string() }),
}).transform(({ data }) => data);

export const errorResponseSchema = z.object({
  error: z.object({ message: z.string().max(4096) }),
});
