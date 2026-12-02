import type {
  CreateWebhookEndpointRequest,
  CreateWebhookEndpointResponse,
  UpdateWebhookEndpointRequest,
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEventType,
  WebhookTestResponse,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Typed client for the `/v1/webhook-endpoints` endpoints.
 *
 * Mirrors the API's `WebhookEndpointsController`. Every endpoint returns
 * the standard `{ success, data }` envelope; `api-client` unwraps it to
 * `data`.
 *
 * Secret handling: the full signing secret is only ever present on the
 * responses of {@link createWebhookEndpoint} and
 * {@link rotateWebhookSecret}. Every other read returns just a
 * `secretHint`.
 */

interface ListWebhookEndpointsEnvelope {
  webhookEndpoints: WebhookEndpoint[];
}

interface ListWebhookDeliveriesEnvelope {
  deliveries: WebhookDelivery[];
}

/** Lists every webhook endpoint for the active organization. */
export async function listWebhookEndpoints(): Promise<WebhookEndpoint[]> {
  const res = await apiGet<ListWebhookEndpointsEnvelope>('/webhook-endpoints');
  return res.webhookEndpoints;
}

/**
 * Creates a webhook endpoint. The returned object carries the full
 * plaintext signing `secret` — shown once.
 */
export async function createWebhookEndpoint(
  input: CreateWebhookEndpointRequest,
): Promise<CreateWebhookEndpointResponse> {
  return apiPost<CreateWebhookEndpointResponse>('/webhook-endpoints', input);
}

/** Updates a webhook endpoint (partial). */
export async function updateWebhookEndpoint(
  id: string,
  input: UpdateWebhookEndpointRequest,
): Promise<WebhookEndpoint> {
  return apiPatch<WebhookEndpoint>(
    '/webhook-endpoints/' + encodeURIComponent(id),
    input,
  );
}

/** Deletes a webhook endpoint. */
export async function deleteWebhookEndpoint(id: string): Promise<void> {
  await apiDelete('/webhook-endpoints/' + encodeURIComponent(id));
}

/**
 * Rotates an endpoint's signing secret. The returned object carries the
 * new full plaintext `secret` — shown once.
 */
export async function rotateWebhookSecret(
  id: string,
): Promise<CreateWebhookEndpointResponse> {
  return apiPost<CreateWebhookEndpointResponse>(
    '/webhook-endpoints/' + encodeURIComponent(id) + '/secret',
    {},
  );
}

/**
 * Sends a test event to an endpoint. Defaults to the synthetic
 * `ping` event; pass an `eventType` to preview any other event kind
 * with its representative sample payload.
 */
export async function sendWebhookTest(
  id: string,
  eventType?: WebhookEventType,
): Promise<WebhookTestResponse> {
  return apiPost<WebhookTestResponse>(
    '/webhook-endpoints/' + encodeURIComponent(id) + '/test',
    eventType ? { eventType } : {},
  );
}

/** Lists the recent delivery log for an endpoint (newest first). */
export async function listWebhookDeliveries(
  id: string,
): Promise<WebhookDelivery[]> {
  const res = await apiGet<ListWebhookDeliveriesEnvelope>(
    '/webhook-endpoints/' + encodeURIComponent(id) + '/deliveries',
  );
  return res.deliveries;
}
