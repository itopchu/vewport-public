import { PartialType } from '@nestjs/swagger';
import { CreateNotificationRuleDto } from './create-notification-rule.dto';

/**
 * Body for `PATCH /v1/notification-rules/:id`. Every field is optional;
 * omitted fields are left unchanged.
 *
 * Note: when `conditions` is supplied without `kind` (or vice versa)
 * `NotificationRulesService` re-validates coherence against the rule's
 * resulting kind, so a partial update can never leave a rule with a
 * `conditions` payload that does not match its `kind`.
 */
export class UpdateNotificationRuleDto extends PartialType(
  CreateNotificationRuleDto,
) {}
