import type {
  NotificationChannel,
  NotificationRule,
  NotificationRuleConditions,
  NotificationRuleKind,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Typed client for the `/v1/notification-rules` endpoints.
 *
 * Mirrors the API's `NotificationRulesController`. Every endpoint returns
 * the standard `{ success, data }` envelope; `api-client` unwraps it to
 * `data`, so the list endpoint resolves directly to a rule array.
 */

/** Body for creating a notification rule. */
export interface CreateNotificationRuleInput {
  kind: NotificationRuleKind;
  enabled?: boolean;
  conditions: NotificationRuleConditions;
  channels: NotificationChannel[];
  /** Optional operator note about what this rule means. */
  description?: string;
}

/** Body for updating a notification rule — all fields optional. */
export interface UpdateNotificationRuleInput {
  kind?: NotificationRuleKind;
  enabled?: boolean;
  conditions?: NotificationRuleConditions;
  channels?: NotificationChannel[];
  /**
   * Operator note. `undefined` leaves the existing value unchanged;
   * an explicit `''` clears it.
   */
  description?: string;
}

/** Lists every notification rule for the active organization. */
export async function listNotificationRules(): Promise<NotificationRule[]> {
  return apiGet<NotificationRule[]>('/notification-rules');
}

/** Creates a notification rule. */
export async function createNotificationRule(
  input: CreateNotificationRuleInput,
): Promise<NotificationRule> {
  return apiPost<NotificationRule>('/notification-rules', input);
}

/** Updates a notification rule (partial). */
export async function updateNotificationRule(
  id: string,
  input: UpdateNotificationRuleInput,
): Promise<NotificationRule> {
  return apiPatch<NotificationRule>(
    '/notification-rules/' + encodeURIComponent(id),
    input,
  );
}

/** Deletes a notification rule. */
export async function deleteNotificationRule(id: string): Promise<void> {
  await apiDelete('/notification-rules/' + encodeURIComponent(id));
}
