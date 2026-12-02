/**
 * Notification / alerting domain types shared between the API and the
 * web dashboard.
 *
 * An organization configures **notification rules** that proactively
 * email someone when an operational condition is met — e.g. a screen
 * has been offline too long, or storage usage has crossed a threshold.
 * A background scheduler evaluates every enabled rule on a fixed
 * interval and, on a *new transition* into the alerting state, sends an
 * email to each configured channel. The transition is tracked so an
 * alert fires once per occurrence rather than every tick.
 *
 * This subset ships the EMAIL channel only. A webhook channel is
 * intentionally out of scope (it depends on the parked outbound-webhook
 * work) — `NotificationChannel` is a discriminated union so a webhook
 * variant can be added later without breaking existing rows.
 */

/**
 * The closed set of conditions a notification rule can watch.
 *
 * String values are stable wire identifiers — they are persisted in the
 * `notification_rules.kind` column and surfaced to the web client, so
 * they must never be renamed without a migration + a client release.
 *
 * `kind` is stored as a plain varchar (not a PG enum type) so a new
 * kind can ship without an `ALTER TYPE` migration; the closed set is
 * enforced at the application layer via this enum.
 */
export enum NotificationRuleKind {
  /** A screen's last heartbeat is older than `conditions.minutes`. */
  SCREEN_OFFLINE = 'screen_offline',
  /** Org storage usage is at or above `conditions.percent` of the plan limit. */
  STORAGE_THRESHOLD = 'storage_threshold',
  /** A screen is still unpaired and its pairing code window has lapsed. */
  PAIRING_CODE_EXPIRED = 'pairing_code_expired',
}

/**
 * Per-kind condition payloads, persisted as JSONB in
 * `notification_rules.conditions`.
 */

/** Condition for {@link NotificationRuleKind.SCREEN_OFFLINE}. */
export interface ScreenOfflineConditions {
  /** Minutes a screen may be unseen before it counts as offline. */
  minutes: number;
}

/** Condition for {@link NotificationRuleKind.STORAGE_THRESHOLD}. */
export interface StorageThresholdConditions {
  /** Storage-usage percentage (1–100) at or above which the rule fires. */
  percent: number;
}

/**
 * Condition for {@link NotificationRuleKind.PAIRING_CODE_EXPIRED}.
 *
 * No tunable fields: a screen "pairing code expired" once it has stayed
 * unpaired past the fixed pairing-code TTL. The object is kept (rather
 * than `null`) so the JSONB shape is uniform across kinds and a future
 * tunable (e.g. a grace window) can be added without a migration.
 */
export type PairingCodeExpiredConditions = Record<string, never>;

/**
 * Discriminated by the owning rule's `kind`. Stored verbatim in the
 * `conditions` JSONB column.
 */
export type NotificationRuleConditions =
  | ScreenOfflineConditions
  | StorageThresholdConditions
  | PairingCodeExpiredConditions;

/**
 * An email delivery channel — the only channel type in this subset.
 *
 * `type` is a discriminant so a `{ type: 'webhook'; url: string }`
 * variant can be added later without a breaking change.
 */
export interface EmailNotificationChannel {
  type: 'email';
  /** Destination email address. */
  address: string;
}

/**
 * A channel an alert is delivered to. Currently email-only; modelled as
 * a union so additional channel types can be introduced later.
 */
export type NotificationChannel = EmailNotificationChannel;

/**
 * A single notification rule as returned by `GET /v1/notification-rules`.
 *
 * Mirrors the API-side `NotificationRuleResponseDto`.
 */
export interface NotificationRule {
  /** Rule id (UUID). */
  id: string;
  /** Owning organization id (UUID). */
  organizationId: string;
  /** The condition this rule watches. */
  kind: NotificationRuleKind;
  /** Whether the scheduler currently evaluates this rule. */
  enabled: boolean;
  /** Kind-specific condition payload. */
  conditions: NotificationRuleConditions;
  /** Delivery channels — at least one; email-only in this subset. */
  channels: NotificationChannel[];
  /**
   * Optional free-text note the operator wrote to explain what this
   * rule is for ("Bakery storefront — head office only", "Late-night
   * lobby check — Sam covers this"). Capped at
   * {@link NOTIFICATION_RULE_MAX_DESCRIPTION} characters. Never shown
   * to end-users; surfaced only in the alerts settings UI so a
   * teammate inheriting the org can see why a rule exists.
   * `null` when the operator left it blank.
   */
  description: string | null;
  /** ISO-8601 timestamp the rule was created. */
  createdAt: string;
  /** ISO-8601 timestamp the rule was last updated. */
  updatedAt: string;
}

/**
 * Response envelope for `GET /v1/notification-rules`.
 */
export interface ListNotificationRulesResponse {
  rules: NotificationRule[];
}

/**
 * The maximum number of channels a single rule may carry. A small cap
 * keeps each alert's fan-out (and the email send loop) bounded.
 */
export const NOTIFICATION_RULE_MAX_CHANNELS = 10;

/**
 * The maximum length of the rule's free-text `description`. A 1000-char
 * cap is comfortable for a paragraph of context but cheap to index and
 * render in the rules list.
 */
export const NOTIFICATION_RULE_MAX_DESCRIPTION = 1000;
