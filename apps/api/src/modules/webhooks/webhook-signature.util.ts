import { createHash, createHmac } from 'node:crypto';

/**
 * Pure HMAC + hashing helpers for outbound webhooks.
 *
 * Kept as standalone functions (no NestJS DI) so they can be unit
 * tested in isolation and reused by both the delivery worker and the
 * delivery service without a circular import.
 *
 * CRITICAL — the signature MUST be computed over the EXACT bytes that
 * are sent as the HTTP body. The caller serialises the payload to a
 * string ONCE, signs that string, and sends that same string. Never
 * re-serialise between signing and sending: a second `JSON.stringify`
 * can reorder keys or change whitespace and the receiver's verification
 * would then fail.
 */

/** `sha256=` prefix on the `X-Vewport-Signature` header value. */
export const WEBHOOK_SIGNATURE_SCHEME = 'sha256';

/**
 * Computes the value of the `X-Vewport-Signature` header for a
 * request body.
 *
 * The returned string is `sha256=<hex>` where `<hex>` is the lower-case
 * hex HMAC-SHA256 of `rawBody` keyed by `secret`. A receiver verifies a
 * request by recomputing this over the body it received and comparing
 * with a constant-time equality check.
 *
 * @param rawBody The exact UTF-8 string sent as the HTTP request body.
 * @param secret  The endpoint's plaintext signing secret.
 */
export function computeWebhookSignature(
  rawBody: string,
  secret: string,
): string {
  const digest = createHmac('sha256', secret)
    .update(rawBody, 'utf8')
    .digest('hex');
  return WEBHOOK_SIGNATURE_SCHEME + '=' + digest;
}

/**
 * SHA-256 hex digest of a request body. Stored on the
 * `webhook_deliveries` row as `payload_hash` so an operator can confirm
 * a receiver saw the same bytes without persisting the full payload.
 */
export function hashWebhookPayload(rawBody: string): string {
  return createHash('sha256').update(rawBody, 'utf8').digest('hex');
}
