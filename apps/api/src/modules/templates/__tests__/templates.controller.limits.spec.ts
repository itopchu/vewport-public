import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { OrgPlan, type PlanLimitError } from '@vewport/shared-types';
import { CHECK_LIMIT_KEY } from '../../../common/decorators/check-limit.decorator';
import { LimitsGuard } from '../../../common/guards/limits.guard';
import { setPlanLimitOverrides } from '../../organizations/organizations.service';
import { TemplatesController } from '../templates.controller';
import type { Organization } from '../../organizations/entities/organization.entity';

/**
 * Regression coverage for the quota-bypass fix on
 * `POST /templates/:id/create-design`.
 *
 * Cloning a template mints a new Design, so the endpoint must carry the SAME
 * `@UseGuards(LimitsGuard)` + `@CheckLimit('designs')` the direct create path
 * has. Before the fix it had neither — a capped org could clone unlimited
 * designs from templates.
 *
 * The guard is driven with a REAL `Reflector`, and the ExecutionContext's
 * handler is the actual `TemplatesController.prototype.createDesign`, so the
 * reflector reads the real decorator metadata. If someone removes
 * `@CheckLimit('designs')` the reflector returns undefined → the guard
 * passes → the 403 test fails. Designs are UNLIMITED on every shipped plan,
 * so `setPlanLimitOverrides` forces a finite designs cap to exercise the
 * block.
 */

const GUARDS_METADATA = '__guards__';

function makeCtxForCreateDesign(orgId = 'org-1'): ExecutionContext {
  const req = { orgId, headers: {} as Record<string, string | undefined> };
  return {
    // The real handler + class so the real Reflector reads the real
    // @CheckLimit metadata off the createDesign method.
    getHandler: () => TemplatesController.prototype.createDesign,
    getClass: () => TemplatesController,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
    getType: () => 'http',
    getArgs: () => [],
    getArgByIndex: () => undefined,
    switchToRpc: () => ({}) as never,
    switchToWs: () => ({}) as never,
  } as unknown as ExecutionContext;
}

function buildGuard(designCount: number): LimitsGuard {
  const org = {
    id: 'org-1',
    plan: OrgPlan.FREE,
    screenAddonQuantity: 0,
    seatAddonQuantity: 0,
    referralStorageBonusMb: 0,
    limits: {
      maxScreens: 1,
      maxStorage: 100,
      maxDesigns: 0,
      maxPreviewRecordings: 0,
    },
  } as unknown as Organization;

  const orgRepo = { findOne: jest.fn(async () => org) };
  const screenRepo = { count: jest.fn(async () => 0) };
  const designRepo = { count: jest.fn(async () => designCount) };
  const previewRecordingRepo = { count: jest.fn(async () => 0) };
  const storageUsage = { usedBytes: jest.fn(async () => 0) };
  const screenQuota = { countPairedDisplays: jest.fn(async () => 0) };

  // ADR-174: the guard lost its membershipRepo param with the teamMembers arm.
  return new LimitsGuard(
    new Reflector(),
    orgRepo as never,
    screenRepo as never,
    designRepo as never,
    previewRecordingRepo as never,
    storageUsage as never,
    screenQuota as never,
  );
}

describe('TemplatesController.createDesign — designs quota enforcement', () => {
  beforeEach(() => {
    // Designs are UNLIMITED on every real plan; force a finite FREE cap so the
    // guard actually evaluates the count instead of short-circuiting.
    setPlanLimitOverrides({ [OrgPlan.FREE]: { maxDesigns: 2 } });
  });
  afterEach(() => {
    setPlanLimitOverrides(null);
  });

  it('blocks a capped org with 403 PLAN_LIMIT_EXCEEDED (kind=designs)', async () => {
    const guard = buildGuard(2); // 2 designs, cap 2 → at the limit
    const ctx = makeCtxForCreateDesign();

    let thrown: unknown;
    try {
      await guard.canActivate(ctx);
    } catch (err: unknown) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ForbiddenException);
    const payload = (thrown as ForbiddenException).getResponse() as PlanLimitError;
    expect(payload.code).toBe('PLAN_LIMIT_EXCEEDED');
    expect(payload.kind).toBe('designs');
    expect(payload.limit).toBe(2);
    expect(payload.current).toBe(2);
  });

  it('allows an org below the designs cap', async () => {
    const guard = buildGuard(1); // 1 design, cap 2 → allowed
    const ctx = makeCtxForCreateDesign();
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('has @CheckLimit("designs") metadata on the createDesign handler', () => {
    const meta = Reflect.getMetadata(
      CHECK_LIMIT_KEY,
      TemplatesController.prototype.createDesign,
    ) as { kind?: string } | undefined;
    expect(meta).toBeDefined();
    expect(meta?.kind).toBe('designs');
  });

  it('registers LimitsGuard on the createDesign handler', () => {
    const guards = (Reflect.getMetadata(
      GUARDS_METADATA,
      TemplatesController.prototype.createDesign,
    ) ?? []) as unknown[];
    expect(guards).toContain(LimitsGuard);
  });
});
