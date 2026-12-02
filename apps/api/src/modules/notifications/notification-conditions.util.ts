import { BadRequestException } from '@nestjs/common';
import {
  NotificationRuleKind,
  type NotificationRuleConditions,
  type ScreenOfflineConditions,
  type StorageThresholdConditions,
} from '@vewport/shared-types';

/**
 * The structural shape `normalizeConditionsForKind` reads from. Both the
 * inbound `NotificationConditionsDto` (create/update body) and a stored
 * `conditions` JSONB row satisfy it, so the helper can be reused for
 * partial updates that re-validate an existing payload.
 */
export interface RawConditionsInput {
  minutes?: number;
  percent?: number;
}

/**
 * Normalises and validates a rule's `conditions` payload against its
 * `kind`.
 *
 * class-validator range-checks the individual numeric fields but cannot
 * branch on the sibling `kind`. This helper closes that gap: it returns
 * a *clean*, kind-specific `conditions` object (dropping any irrelevant
 * fields) and throws a `BadRequestException` when the required field for
 * the kind is missing. The numeric bounds themselves are re-checked
 * here too so the rule cannot be persisted with an out-of-range value
 * even if it bypassed the DTO layer.
 *
 * Used by `NotificationRulesService` on create and update so a rule's
 * stored `conditions` JSONB is always coherent with its `kind`.
 */
export function normalizeConditionsForKind(
  kind: NotificationRuleKind,
  raw: RawConditionsInput,
): NotificationRuleConditions {
  switch (kind) {
    case NotificationRuleKind.SCREEN_OFFLINE: {
      const minutes = raw.minutes;
      if (
        minutes === undefined ||
        !Number.isInteger(minutes) ||
        minutes < 1 ||
        minutes > 10_080
      ) {
        throw new BadRequestException(
          'A screen-offline rule requires conditions.minutes (an integer between 1 and 10080)',
        );
      }
      const result: ScreenOfflineConditions = { minutes };
      return result;
    }
    case NotificationRuleKind.STORAGE_THRESHOLD: {
      const percent = raw.percent;
      if (
        percent === undefined ||
        !Number.isInteger(percent) ||
        percent < 1 ||
        percent > 100
      ) {
        throw new BadRequestException(
          'A storage-threshold rule requires conditions.percent (an integer between 1 and 100)',
        );
      }
      const result: StorageThresholdConditions = { percent };
      return result;
    }
    case NotificationRuleKind.PAIRING_CODE_EXPIRED: {
      // No tunable fields — any supplied values are intentionally
      // dropped so the stored payload is the canonical empty object.
      return {};
    }
    default: {
      // Exhaustiveness guard — a new kind must extend this switch.
      const exhaustive: never = kind;
      throw new BadRequestException(
        'Unsupported notification rule kind: ' + String(exhaustive),
      );
    }
  }
}
