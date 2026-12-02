import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentPublicationDecisionState, AgentPublicationPlanSnapshot, AgentRestorePlanSnapshot, ScreenNowPlaying } from '@vewport/shared-types';
import { executeReviewedSchema, preparePublicationSchema, prepareRestoreSchema, publicationPlanResponseSchema,
  restorePlanResponseSchema, reviewDecisionQuerySchema, reviewDecisionResponseSchema, screenNowPlayingResponseSchema } from './publication-schemas.js';

const ID = 'abcdefab-1111-4111-8111-111111111111', DRAFT = '22222222-2222-4222-8222-222222222222';
const DESIGN = '33333333-3333-4333-8333-333333333333', SCREEN = '44444444-4444-4444-8444-444444444444';
const SOURCE = '55555555-5555-4555-8555-555555555555', PLAYLIST = '66666666-6666-4666-8666-666666666666';
const COMPOSITION = '77777777-7777-4777-8777-777777777777', DECISION = '88888888-8888-4888-8888-888888888888';
const CREATED = '2030-01-01T12:00:00.000Z', EXPIRES = '2030-01-01T12:10:00.000Z';
const envelope = (data: unknown) => ({ success: true, data });

function publication(): AgentPublicationPlanSnapshot {
  return { id: ID, state: 'prepared', draft: { operationId: DRAFT, sourceDesignId: DESIGN, sha256: 'a'.repeat(64), expiresAt: EXPIRES },
    context: { capturedAt: CREATED, target: { id: SCREEN, name: 'Owned screen', slug: 'owned-screen', width: 640, height: 360 },
      priorAssignment: { playlistId: null, groupId: null, kioskAppId: null },
      effective: { kind: null, referenceId: null, fingerprint: 'b'.repeat(64), nextBoundaryAt: null } },
    createdAt: CREATED, expiresAt: EXPIRES, reviewPath: '/v1/agent/publication-reviews/' + ID,
    reviewUrl: 'https://dashboard.example.invalid/agent/publications/' + ID };
}
function restore(): AgentRestorePlanSnapshot {
  const { draft, ...base } = publication(); void draft;
  return { ...base, kind: 'restore', publicationOperationId: SOURCE, sourceCommittedAt: '2030-01-01T11:00:00.000Z',
    restoreTo: { playlistId: null, playlistName: null, mode: 'inherit' },
    reviewPath: '/v1/agent/restore-reviews/' + ID, reviewUrl: 'http://127.0.0.1:4401/agent/restores/' + ID };
}
function decision(): AgentPublicationDecisionState {
  return { planId: ID, current: { id: DECISION, planId: ID, decision: 'approved', sequence: 1, reviewerUserId: SCREEN,
    createdAt: '2020-01-01T12:00:00.000Z', expiresAt: '2020-01-01T12:10:00.000Z' } };
}
function nowPlaying(playhead = true): ScreenNowPlaying {
  return { source: 'playlist', playlistId: PLAYLIST, playlistName: 'Owned playlist', totalItems: 1, currentItemIndex: 0,
    currentCompositionId: COMPOSITION, currentCompositionName: 'Owned composition', advanceAt: null, emergencyOverrideUrl: null,
    activeScheduleId: null, activeScheduleName: null, playhead: playhead ? { itemIndex: 0, positionSec: 3, durationSec: 10,
      reportedAt: '2020-01-01T12:00:00.000Z' } : null };
}
afterEach(() => { vi.restoreAllMocks(); });

describe('Staged publication input and public metadata boundaries', () => {
  it('normalizes all operation identities and rejects unknown authority/request fields', () => {
    expect(preparePublicationSchema.parse({ draftOperationId: ID.toUpperCase(), screenId: SCREEN })).toEqual({ draftOperationId: ID, screenId: SCREEN });
    expect(prepareRestoreSchema.parse({ publicationOperationId: ID.toUpperCase() })).toEqual({ publicationOperationId: ID });
    expect(executeReviewedSchema.parse({ operationId: ID.toUpperCase(), approvedDecisionId: DECISION })).toEqual({ operationId: ID, approvedDecisionId: DECISION });
    expect(reviewDecisionQuerySchema.parse({ operationId: ID, action: 'restore' })).toEqual({ operationId: ID, action: 'restore' });
    expect(preparePublicationSchema.safeParse({ draftOperationId: 'invalid', screenId: SCREEN }).success).toBe(false);
    expect(prepareRestoreSchema.safeParse({ publicationOperationId: SOURCE, apiKey: 'private' }).success).toBe(false);
    expect(executeReviewedSchema.safeParse({ operationId: ID, approvedDecisionId: DECISION, approve: true }).success).toBe(false);
    expect(reviewDecisionQuerySchema.safeParse({ operationId: ID, action: 'approved' }).success).toBe(false);
  });

  it('accepts metadata-only plans, a distinct dashboard origin and legacy255-character names/dimensions', () => {
    const value = publication(); value.context.target.name = 'n'.repeat(255); value.context.target.slug = 's'.repeat(255);
    value.context.target.width = 10_240;
    expect(publicationPlanResponseSchema.parse(envelope(value))).toEqual(value);
    const inherited = restore(); expect(restorePlanResponseSchema.parse(envelope(inherited))).toEqual(inherited);
    const playlist = { ...inherited, restoreTo: { mode: 'playlist', playlistId: PLAYLIST, playlistName: 'p'.repeat(255) } };
    expect(restorePlanResponseSchema.parse(envelope(playlist))).toEqual(playlist);
  });

  it.each([
    'http://public.example.invalid/agent/publications/' + ID,
    'javascript:alert(1)',
    'https://user:private@dashboard.example.invalid/agent/publications/' + ID,
    'https://dashboard.example.invalid/agent/publications/' + ID + '?approval=private',
    'https://dashboard.example.invalid/agent/publications/' + ID + '#private',
    'https://dashboard.example.invalid/agent/publications/' + SOURCE,
    'https://dashboard.example.invalid/agent/restores/' + ID,
  ])('refuses unsafe or mismatched review link %s', reviewUrl => {
    expect(publicationPlanResponseSchema.safeParse(envelope({ ...publication(), reviewUrl })).success).toBe(false);
  });

  it('rejects private context/body/envelope fields and invalid metadata bounds or date/reference relationships', () => {
    const value = publication();
    const invalid: unknown[] = [
      { ...value, body: { canvas: 'private' } },
      { ...value, context: { ...value.context, revisions: [] } },
      { ...value, context: { ...value.context, effective: { ...value.context.effective, referenceId: 'https://private.invalid/signed' } } },
      { ...value, context: { ...value.context, target: { ...value.context.target, name: 'x'.repeat(256) } } },
      { ...value, context: { ...value.context, target: { ...value.context.target, width: 0 } } },
      { ...value, context: { ...value.context, target: { ...value.context.target, width: Infinity } } },
      { ...value, context: { ...value.context, effective: { ...value.context.effective, kind: 'playlist', referenceId: null } } },
      { ...value, draft: { ...value.draft, operationId: ID } },
      { ...value, draft: { ...value.draft, sha256: 'not-sha256' } },
      { ...value, draft: { ...value.draft, expiresAt: CREATED } },
      { ...value, expiresAt: CREATED },
      { ...value, reviewPath: '/v1/agent/publication-reviews/' + SOURCE },
    ];
    for (const item of invalid) expect(publicationPlanResponseSchema.safeParse(envelope(item)).success).toBe(false);
    expect(publicationPlanResponseSchema.safeParse({ ...envelope(value), privateCommit: {} }).success).toBe(false);
  });

  it('rejects restore mode/null, source/date and private-source mismatches without inventing a draft', () => {
    const value = restore();
    for (const item of [
      { ...value, restoreTo: { mode: 'inherit', playlistId: PLAYLIST, playlistName: null } },
      { ...value, restoreTo: { mode: 'playlist', playlistId: null, playlistName: null } },
      { ...value, restoreTo: { mode: 'inherit', playlistId: null, playlistName: 'Hidden prior name' } },
      { ...value, publicationOperationId: ID },
      { ...value, sourceCommittedAt: EXPIRES },
      { ...value, sourceCommitSha256: 'a'.repeat(64) },
      { ...value, draft: publication().draft },
    ]) expect(restorePlanResponseSchema.safeParse(envelope(item)).success).toBe(false);
  });
});

describe('Current human decision metadata', () => {
  it('accepts no decision and past approval without consulting the client clock', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2100-01-01T00:00:00.000Z'));
    expect(reviewDecisionResponseSchema.parse(envelope({ planId: ID, current: null }))).toEqual({ planId: ID, current: null });
    expect(reviewDecisionResponseSchema.parse(envelope(decision()))).toEqual(decision());
  });

  it('requires matching plan identities, complete public fields, ordered dates and a terminal rejection at256', () => {
    const value = decision(); if (!value.current) throw new Error('Expected decision fixture');
    expect(reviewDecisionResponseSchema.parse(envelope({ ...value, current: { ...value.current, decision: 'rejected', sequence: 256 } })).current?.sequence).toBe(256);
    for (const current of [
      { ...value.current, planId: SOURCE }, { ...value.current, sequence: 0 }, { ...value.current, sequence: 256 },
      { ...value.current, sequence: 1.5 }, { ...value.current, expiresAt: value.current.createdAt },
      { ...value.current, contextSha256: 'a'.repeat(64) }, { ...value.current, clientNonce: SOURCE },
    ]) expect(reviewDecisionResponseSchema.safeParse(envelope({ ...value, current })).success).toBe(false);
    expect(reviewDecisionResponseSchema.safeParse(envelope({ planId: ID })).success).toBe(false);
  });
});

describe('Safe Now Playing projection', () => {
  it.each(['emergency-override', 'schedule', 'playlist', 'design', 'livestream', 'videowall', 'sleep', 'none'] as const)('retains explicit nullable server-selection fields for %s', source => {
    const value: ScreenNowPlaying = { source, playlistId: null, playlistName: null, totalItems: 0, currentItemIndex: null,
      currentCompositionId: null, currentCompositionName: null, advanceAt: null, emergencyOverrideUrl: null,
      activeScheduleId: null, activeScheduleName: null, playhead: null };
    const parsed = screenNowPlayingResponseSchema.parse(envelope(value));
    expect(parsed).toEqual({ source, playlistId: null, playlistName: null, totalItems: 0, currentItemIndex: null,
      currentCompositionId: null, currentCompositionName: null, advanceAt: null, activeScheduleId: null, activeScheduleName: null, playhead: null });
  });

  it('removes a raw takeover URL including its private query and preserves server-reported telemetry despite clock skew', () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2100-01-01T00:00:00.000Z'));
    const value = nowPlaying(); value.emergencyOverrideUrl = 'https://private.example.invalid/watch?capability=PRIVATE_MARKER';
    const parsed = screenNowPlayingResponseSchema.parse(envelope(value));
    expect(parsed.playhead).toEqual(value.playhead); expect(parsed).not.toHaveProperty('emergencyOverrideUrl');
    expect(JSON.stringify(parsed)).not.toContain('PRIVATE_MARKER');
    const future = nowPlaying(); if (!future.playhead) throw new Error('Expected telemetry fixture'); future.playhead.reportedAt = '2099-01-01T12:00:00.000Z';
    expect(screenNowPlayingResponseSchema.parse(envelope(future)).playhead?.reportedAt).toBe(future.playhead.reportedAt);
  });

  it('rejects inconsistent, nonfinite, unbounded or private telemetry and requires explicit nulls', () => {
    const value = nowPlaying(); if (!value.playhead) throw new Error('Expected telemetry fixture');
    const invalid: unknown[] = [
      { ...value, source: 'rendered' }, { ...value, source: 'none' }, { ...value, playlistId: null }, { ...value, currentCompositionId: null },
      { ...value, currentItemIndex: 1 }, { ...value, totalItems: 0 }, { ...value, playlistName: 'x'.repeat(256) },
      { ...value, playhead: { ...value.playhead, itemIndex: 1 } },
      { ...value, playhead: { ...value.playhead, positionSec: 11 } },
      { ...value, playhead: { ...value.playhead, positionSec: Infinity } },
      { ...value, playhead: { ...value.playhead, durationSec: -1 } },
      { ...value, playhead: { ...value.playhead, reportedAt: 'yesterday' } },
      { ...value, playhead: { ...value.playhead, token: 'private' } },
      { ...value, afterRevisions: [] },
    ];
    for (const item of invalid) expect(screenNowPlayingResponseSchema.safeParse(envelope(item)).success).toBe(false);
    const { activeScheduleName, ...missing } = value; void activeScheduleName;
    expect(screenNowPlayingResponseSchema.safeParse(envelope(missing)).success).toBe(false);
    expect(screenNowPlayingResponseSchema.parse(envelope({ ...value, playhead: { ...value.playhead, durationSec: null } })).playhead?.durationSec).toBeNull();
  });
});
