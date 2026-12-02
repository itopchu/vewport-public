import { createHmac } from 'node:crypto';
import {
  WEBHOOK_SIGNATURE_SCHEME,
  computeWebhookSignature,
  hashWebhookPayload,
} from '../webhook-signature.util';

/**
 * Unit tests for the pure HMAC + hashing helpers.
 *
 * The signature contract is load-bearing: a receiver verifies a webhook
 * by recomputing exactly this over the bytes it received. These tests
 * pin the format, the determinism, and the body-sensitivity that make
 * verification possible.
 */
describe('webhook-signature.util', () => {
  const SECRET = 'whsec_testsecret0123456789';
  const BODY = '{"event":"ping","deliveryId":"d1"}';

  describe('computeWebhookSignature', () => {
    it('produces a "sha256=<hex>" formatted header value', () => {
      const sig = computeWebhookSignature(BODY, SECRET);
      expect(sig.startsWith(WEBHOOK_SIGNATURE_SCHEME + '=')).toBe(true);
      const hex = sig.slice((WEBHOOK_SIGNATURE_SCHEME + '=').length);
      // HMAC-SHA256 hex digest is exactly 64 lowercase hex chars.
      expect(hex).toMatch(/^[0-9a-f]{64}$/);
    });

    it('matches a hand-rolled HMAC-SHA256 of the exact body', () => {
      const expected =
        WEBHOOK_SIGNATURE_SCHEME +
        '=' +
        createHmac('sha256', SECRET).update(BODY, 'utf8').digest('hex');
      expect(computeWebhookSignature(BODY, SECRET)).toBe(expected);
    });

    it('is deterministic — same body + secret yields the same signature', () => {
      const a = computeWebhookSignature(BODY, SECRET);
      const b = computeWebhookSignature(BODY, SECRET);
      expect(a).toBe(b);
    });

    it('changes when the body changes by a single byte', () => {
      const a = computeWebhookSignature(BODY, SECRET);
      const b = computeWebhookSignature(BODY + ' ', SECRET);
      expect(a).not.toBe(b);
    });

    it('changes when the secret changes', () => {
      const a = computeWebhookSignature(BODY, SECRET);
      const b = computeWebhookSignature(BODY, SECRET + 'x');
      expect(a).not.toBe(b);
    });

    it('signs the raw bytes — re-serialising the body would break verification', () => {
      // Two JSON strings that parse to the same object but differ in
      // whitespace MUST yield different signatures: the signature is
      // over bytes, not semantics. This is why the producer serialises
      // once and the worker sends that exact string.
      const compact = '{"a":1,"b":2}';
      const spaced = '{ "a": 1, "b": 2 }';
      expect(JSON.stringify(JSON.parse(compact))).toBe(
        JSON.stringify(JSON.parse(spaced)),
      );
      expect(computeWebhookSignature(compact, SECRET)).not.toBe(
        computeWebhookSignature(spaced, SECRET),
      );
    });

    it('handles non-ASCII bodies (UTF-8) consistently', () => {
      const unicode = '{"name":"Café — Übersicht 日本語"}';
      const sig = computeWebhookSignature(unicode, SECRET);
      const expected =
        WEBHOOK_SIGNATURE_SCHEME +
        '=' +
        createHmac('sha256', SECRET).update(unicode, 'utf8').digest('hex');
      expect(sig).toBe(expected);
    });
  });

  describe('hashWebhookPayload', () => {
    it('produces a 64-char lowercase hex SHA-256 digest', () => {
      expect(hashWebhookPayload(BODY)).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is deterministic for the same body', () => {
      expect(hashWebhookPayload(BODY)).toBe(hashWebhookPayload(BODY));
    });

    it('differs for different bodies', () => {
      expect(hashWebhookPayload(BODY)).not.toBe(hashWebhookPayload(BODY + '!'));
    });
  });
});
