import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import type { PlanLimitKind } from '@vewport/shared-types';

export const CHECK_LIMIT_KEY = 'checkLimit';

export interface CheckLimitMetadata {
  kind: PlanLimitKind;
  /**
   * If provided, the guard will read `req.headers[<header>]` as a number
   * and add it to the current usage before comparing against the cap.
   * Used by the media upload path (Content-Length), where the incoming
   * payload size must participate in the check.
   */
  incomingSizeHeader?: string;
}

/**
 * Marks an endpoint for LimitsGuard enforcement. The guard will fetch the
 * active org's plan, look up the cap for `kind`, query current usage, and
 * throw 403 PLAN_LIMIT_EXCEEDED when `current + incomingSize >= limit`.
 */
export const CheckLimit = (
  kind: PlanLimitKind,
  options: { incomingSizeHeader?: string } = {},
): CustomDecorator<typeof CHECK_LIMIT_KEY> =>
  SetMetadata(CHECK_LIMIT_KEY, {
    kind,
    incomingSizeHeader: options.incomingSizeHeader,
  } satisfies CheckLimitMetadata);
