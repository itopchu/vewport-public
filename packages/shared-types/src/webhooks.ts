/**
 * Outbound-webhook domain types shared between the API and the web
 * dashboard.
 *
 * An organization registers one or more **webhook endpoints** — a URL
 * Vewport `POST`s a JSON event to whenever a subscribed org event
 * occurs (a screen going offline, a schedule changing, a member being
 * invited). Each delivery is signed with an HMAC-SHA256 of the exact
 * request body using the endpoint's per-endpoint secret, so a receiver
 * can verify the request genuinely originated from Vewport.
 *
 * The API already emits the underlying state transitions on its
 * WebSocket; the webhook delivery service converts those transitions
 * into signed HTTP POSTs with bounded exponential-backoff retries.
 */

/**
 * The closed set of event kinds a webhook endpoint can subscribe to.
 *
 * String values are stable wire identifiers — they are persisted in the
 * `webhook_endpoints.event_types` JSONB column, sent on the
 * `X-Vewport-Event` header, and surfaced to the web client, so
 * they must never be renamed without a migration + a client release.
 *
 * Every value here corresponds to a transition the API genuinely
 * already emits:
 *  - `SCREEN_OFFLINE` / `SCREEN_ONLINE` — emitted by the screens
 *    gateway / `OfflineGraceService` on a real online↔offline flip.
 *  - `SCHEDULE_CHANGED` — emitted by `SchedulesService` on schedule
 *    create / update / delete.
 *  - `MEMBER_INVITED` — emitted by `MembersService.invite`.
 *
 * `PING` is the synthetic event sent by the "send test" action; it is
 * NOT subscribable (it is always delivered to the targeted endpoint
 * regardless of its `eventTypes`), so it is excluded from
 * {@link SUBSCRIBABLE_WEBHOOK_EVENT_TYPES}.
 */
export enum WebhookEventType {
  /** A screen transitioned from online to offline. */
  SCREEN_OFFLINE = 'screen.offline',
  /** A screen transitioned from offline to online. */
  SCREEN_ONLINE = 'screen.online',
  /** A schedule was created, updated, or deleted. */
  SCHEDULE_CHANGED = 'schedule.changed',
  /** A new member was invited to the organization. */
  MEMBER_INVITED = 'member.invited',
  /** Synthetic test event sent by the "send test" action. */
  PING = 'ping',
}

/**
 * The event types a user may subscribe an endpoint to. `PING` is
 * deliberately excluded — it is a test-only event always delivered to
 * the targeted endpoint.
 */
export const SUBSCRIBABLE_WEBHOOK_EVENT_TYPES: readonly WebhookEventType[] = [
  WebhookEventType.SCREEN_OFFLINE,
  WebhookEventType.SCREEN_ONLINE,
  WebhookEventType.SCHEDULE_CHANGED,
  WebhookEventType.MEMBER_INVITED,
] as const;

/** Type guard: is `value` a known {@link WebhookEventType}? */
export function isWebhookEventType(value: unknown): value is WebhookEventType {
  return (
    typeof value === 'string' &&
    (Object.values(WebhookEventType) as string[]).includes(value)
  );
}

/**
 * Lifecycle status of a single webhook delivery attempt-set.
 *
 * A row starts `PENDING`, flips to `SUCCEEDED` on a 2xx response, or
 * `FAILED` once every retry attempt is exhausted.
 */
export enum WebhookDeliveryStatus {
  PENDING = 'pending',
  SUCCEEDED = 'succeeded',
  FAILED = 'failed',
}

/**
 * A webhook endpoint as returned by `GET /v1/webhook-endpoints`.
 *
 * The signing `secret` is NEVER projected onto this shape — it is
 * returned exactly once, in {@link CreateWebhookEndpointResponse}, at
 * creation time (and again only via the explicit rotate-secret action).
 * Mirrors the API-side `WebhookEndpointResponseDto`.
 */
export interface WebhookEndpoint {
  /** Endpoint id (UUID). */
  id: string;
  /** Owning organization id (UUID). */
  organizationId: string;
  /** Destination URL — an `http(s)://` address. */
  url: string;
  /** Whether deliveries are currently dispatched to this endpoint. */
  enabled: boolean;
  /** Event kinds this endpoint is subscribed to. */
  eventTypes: WebhookEventType[];
  /** Optional human-readable description. */
  description: string | null;
  /**
   * A non-reversible hint of the secret (last 4 chars) so the UI can
   * show "…a1b2" without ever re-exposing the full secret.
   */
  secretHint: string;
  /** ISO-8601 timestamp the endpoint was created. */
  createdAt: string;
  /** ISO-8601 timestamp the endpoint was last updated. */
  updatedAt: string;
}

/**
 * One-shot response from `POST /v1/webhook-endpoints` and from the
 * rotate-secret action. Carries the full plaintext signing `secret` —
 * the only times it is ever exposed. Callers MUST persist it
 * immediately.
 */
export interface CreateWebhookEndpointResponse extends WebhookEndpoint {
  /**
   * Full plaintext signing secret (format: `whsec_<48-char-base64url>`).
   * Shown once — used to verify the `X-Vewport-Signature` header.
   */
  secret: string;
}

/** Body for `POST /v1/webhook-endpoints`. */
export interface CreateWebhookEndpointRequest {
  url: string;
  eventTypes: WebhookEventType[];
  description?: string;
  enabled?: boolean;
}

/** Body for `PATCH /v1/webhook-endpoints/:id` — all fields optional. */
export interface UpdateWebhookEndpointRequest {
  url?: string;
  eventTypes?: WebhookEventType[];
  description?: string | null;
  enabled?: boolean;
}

/** Response envelope for `GET /v1/webhook-endpoints`. */
export interface ListWebhookEndpointsResponse {
  webhookEndpoints: WebhookEndpoint[];
}

/**
 * A single delivery-log row as returned by
 * `GET /v1/webhook-endpoints/:id/deliveries`. Recent attempts only —
 * the API keeps the last {@link WEBHOOK_DELIVERY_HISTORY_LIMIT} per
 * endpoint.
 */
export interface WebhookDelivery {
  /** Delivery id (UUID). Also sent on the `X-Vewport-Delivery` header. */
  id: string;
  /** Endpoint this delivery targeted. */
  endpointId: string;
  /** Event kind delivered. */
  eventType: WebhookEventType;
  /** Lifecycle status. */
  status: WebhookDeliveryStatus;
  /** HTTP status of the last attempt, or null if no response was received. */
  responseStatus: number | null;
  /** Number of attempts made so far. */
  attempts: number;
  /** Last error message, or null on success / no failure yet. */
  lastError: string | null;
  /** ISO-8601 timestamp the delivery was enqueued. */
  createdAt: string;
  /** ISO-8601 timestamp the delivery succeeded, or null. */
  deliveredAt: string | null;
}

/** Response envelope for `GET /v1/webhook-endpoints/:id/deliveries`. */
export interface ListWebhookDeliveriesResponse {
  deliveries: WebhookDelivery[];
}

/** Response from `POST /v1/webhook-endpoints/:id/test`. */
export interface WebhookTestResponse {
  /** The delivery id of the enqueued synthetic `ping` event. */
  deliveryId: string;
}

/**
 * The wire shape of every webhook request body. The receiver can rely
 * on this envelope for all event kinds; `data` varies per `event`.
 */
export interface WebhookEventPayload {
  /** The event kind — also echoed on the `X-Vewport-Event` header. */
  event: WebhookEventType;
  /** Delivery id — also echoed on the `X-Vewport-Delivery` header. */
  deliveryId: string;
  /** Organization the event belongs to. */
  organizationId: string;
  /** ISO-8601 timestamp the event occurred. */
  occurredAt: string;
  /** Event-specific payload. Shape depends on `event`. */
  data: Record<string, unknown>;
}

/** Plaintext-secret prefix. `whsec_` mirrors the common webhook convention. */
export const WEBHOOK_SECRET_PREFIX = 'whsec_' as const;

/** HTTP header carrying the `sha256=<hex>` HMAC signature of the body. */
export const WEBHOOK_SIGNATURE_HEADER = 'X-Vewport-Signature' as const;

/** HTTP header carrying the {@link WebhookEventType} of the delivery. */
export const WEBHOOK_EVENT_HEADER = 'X-Vewport-Event' as const;

/** HTTP header carrying the delivery id (UUID) of the delivery. */
export const WEBHOOK_DELIVERY_HEADER = 'X-Vewport-Delivery' as const;

/** Maximum number of webhook endpoints a single organization may have. */
export const WEBHOOK_ENDPOINT_MAX_PER_ORG = 20;

/** Maximum delivery-log rows retained per endpoint (pruned on insert). */
export const WEBHOOK_DELIVERY_HISTORY_LIMIT = 50;

/** Maximum delivery attempts (initial + retries) before a delivery fails. */
export const WEBHOOK_DELIVERY_MAX_ATTEMPTS = 5;

/**
 * Static documentation for a single webhook event kind. Used by the
 * dashboard's settings UI to teach integrators what each event
 * means + what payload to expect, and by the API to build the test
 * delivery body for any event kind the user picks.
 *
 * Keeping the catalog in `shared-types` guarantees that "what we
 * document" and "what we actually POST" are the same shape — a
 * single source of truth for both surfaces.
 */
export interface WebhookEventDoc {
  /** The event kind this entry documents. */
  eventType: WebhookEventType;
  /** When the event fires, in plain English. */
  trigger: string;
  /** A representative `data` block — exactly what receivers will see. */
  sampleData: Record<string, unknown>;
}

/**
 * Catalog of every emittable webhook event kind, with its
 * description and a representative sample payload. The dashboard
 * renders this to users in Settings -> Webhooks so they understand
 * what each event carries; the API uses the same `sampleData`
 * shape when sending a test delivery.
 */
export const WEBHOOK_EVENT_DOCS: Readonly<Record<WebhookEventType, WebhookEventDoc>> = {
  [WebhookEventType.SCREEN_OFFLINE]: {
    eventType: WebhookEventType.SCREEN_OFFLINE,
    trigger:
      'A screen stops sending heartbeats for longer than the offline-grace window and is marked offline.',
    sampleData: {
      screenId: '5a3d6f9c-2a4b-4d1f-9e2a-7b3c1d4e5f60',
      screenName: 'Lobby — North',
      location: 'HQ / Ground Floor',
      lastSeenAt: '2026-05-23T17:42:08.512Z',
      offlineSinceMinutes: 5,
    },
  },
  [WebhookEventType.SCREEN_ONLINE]: {
    eventType: WebhookEventType.SCREEN_ONLINE,
    trigger:
      'A previously offline screen reconnects and resumes sending heartbeats.',
    sampleData: {
      screenId: '5a3d6f9c-2a4b-4d1f-9e2a-7b3c1d4e5f60',
      screenName: 'Lobby — North',
      location: 'HQ / Ground Floor',
      reconnectedAt: '2026-05-23T17:47:11.105Z',
      downtimeSeconds: 303,
    },
  },
  [WebhookEventType.SCHEDULE_CHANGED]: {
    eventType: WebhookEventType.SCHEDULE_CHANGED,
    trigger:
      'A schedule (the playlist-to-screen mapping for a calendar window) is created, updated, or deleted.',
    sampleData: {
      scheduleId: 'd2e8c1a0-7e9f-4b3a-9c5d-1a2b3c4d5e6f',
      scheduleName: 'Weekday Mornings — Lobby',
      action: 'updated',
      screenIds: [
        '5a3d6f9c-2a4b-4d1f-9e2a-7b3c1d4e5f60',
        '8b1e7d2c-4f6a-4c2b-9d3e-2c4b5a6f7d8e',
      ],
      effectiveFrom: '2026-05-24T07:00:00.000Z',
      effectiveTo: '2026-05-24T12:00:00.000Z',
    },
  },
  [WebhookEventType.MEMBER_INVITED]: {
    eventType: WebhookEventType.MEMBER_INVITED,
    trigger:
      'An owner or admin invites a new member to the organization.',
    sampleData: {
      inviteId: 'f4a2b1d0-9c8e-4d7b-8a3f-1e2d3c4b5a6f',
      invitedEmail: 'new.member@example.com',
      invitedRole: 'editor',
      invitedBy: {
        userId: '0a1b2c3d-4e5f-6789-abcd-ef0123456789',
        email: 'owner@example.com',
      },
      expiresAt: '2026-05-30T17:42:08.512Z',
    },
  },
  [WebhookEventType.PING]: {
    eventType: WebhookEventType.PING,
    trigger:
      'Synthetic event sent by the "Send test event" button to verify your endpoint can receive and accept webhook deliveries.',
    sampleData: {
      message: 'This is a test event from Vewport.',
      endpointId: '00000000-0000-0000-0000-000000000000',
    },
  },
};
