import { createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import {
  serializeSoftwarePurchaseClaims,
  softwarePurchaseSigningInput,
} from '@vewport/shared-types';
import type {
  SoftwarePurchaseClaims,
  SoftwarePurchaseEnvelope,
  SoftwarePurchaseVerification,
} from '@vewport/shared-types';

const MAX_PROOF_BYTES = 64 * 1024;
const MAX_TRUST_BYTES = 8 * 1024;
const MAX_ENCODED_KEY_CHARACTERS = 512;
const KEY_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
type FailureCode = Extract<SoftwarePurchaseVerification, { state: 'unverifiable' }>['code'];
const failure = (code: FailureCode): SoftwarePurchaseVerification => ({ state: 'unverifiable', code });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function keyId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && KEY_ID.test(value);
}

/** Buffer's permissive decoder is never used without a canonical round trip. */
function base64url(value: unknown, maximumCharacters: number): Buffer | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximumCharacters || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.toString('base64url') === value ? decoded : null;
}

function canonicalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_Z.test(value)) return false;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
}

function supportedClaims(value: unknown): value is SoftwarePurchaseClaims {
  if (!record(value) || !exactFields(value, ['format', 'product', 'purchaseId', 'licenseeReference', 'purchasedVersion', 'issuedAt', 'screenEntitlement'])) return false;
  return value.format === 1 && value.product === 'vewport'
    && typeof value.purchaseId === 'string' && UUID_V4.test(value.purchaseId)
    && typeof value.licenseeReference === 'string' && UUID_V4.test(value.licenseeReference)
    && typeof value.purchasedVersion === 'string' && value.purchasedVersion.length <= 64 && VERSION.test(value.purchasedVersion)
    && canonicalDate(value.issuedAt) && value.screenEntitlement === 'unlimited';
}

/**
 * Canonical compact JSON avoids duplicate-key ambiguity without a second JSON
 * parser. All configured keys must be bounded canonical public Ed25519 SPKI;
 * invalid unused entries also fail closed. Private keys never enter this API.
 */
function trustedKeys(serialized: string): Map<string, KeyObject> | null {
  if (serialized.length === 0 || Buffer.byteLength(serialized, 'utf8') > MAX_TRUST_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (!record(parsed) || JSON.stringify(parsed) !== serialized) return null;
    const entries = Object.entries(parsed);
    if (entries.length === 0 || entries.length > 4) return null;
    const keys = new Map<string, KeyObject>();
    for (const [id, encoded] of entries) {
      if (!keyId(id)) return null;
      const bytes = base64url(encoded, MAX_ENCODED_KEY_CHARACTERS);
      if (!bytes) return null;
      const publicKey = createPublicKey({ key: bytes, type: 'spki', format: 'der' });
      if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519'
        || !publicKey.export({ type: 'spki', format: 'der' }).equals(bytes)) return null;
      keys.set(id, publicKey);
    }
    return keys;
  } catch { return null; }
}

/**
 * Verify an offline signed purchase statement. This does not activate software,
 * grant a workspace, check payment/revocation or impose update/support expiry.
 * Empty proof is the unconfigured state. Nonempty inputs return only fixed
 * diagnostic codes or the bounded public projection; no proof or licensee leaks.
 */
export function verifySoftwarePurchaseProof(
  proof: string,
  trustedPublicKeysJson: string,
  maximumBytes: number,
): SoftwarePurchaseVerification {
  if (proof === '') return { state: 'not-configured' };
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > MAX_PROOF_BYTES) return failure('INVALID_TRUST_CONFIG');
  if (typeof proof !== 'string' || Buffer.byteLength(proof, 'utf8') > maximumBytes) return failure('MALFORMED_PROOF');
  if (typeof trustedPublicKeysJson !== 'string') return failure('INVALID_TRUST_CONFIG');
  let envelope: SoftwarePurchaseEnvelope;
  let payload: Buffer;
  let signature: Buffer;
  let decodedClaims: string;
  let claims: unknown;
  try {
    const parsed: unknown = JSON.parse(proof);
    if (!record(parsed) || !exactFields(parsed, ['format', 'keyId', 'payload', 'signature'])
      || parsed.format !== 'vewport-software-purchase-v1' || !keyId(parsed.keyId)
      || typeof parsed.payload !== 'string' || typeof parsed.signature !== 'string') return failure('MALFORMED_PROOF');
    envelope = { format: parsed.format, keyId: parsed.keyId, payload: parsed.payload, signature: parsed.signature };
    if (JSON.stringify(envelope) !== proof) return failure('MALFORMED_PROOF');
    const decodedPayload = base64url(envelope.payload, maximumBytes);
    const decodedSignature = base64url(envelope.signature, 86);
    if (!decodedPayload || !decodedSignature || decodedSignature.length !== 64) return failure('MALFORMED_PROOF');
    payload = decodedPayload; signature = decodedSignature;
    // Re-encoding catches invalid UTF-8 and BOM normalization without accepting
    // replacement characters as the signed JSON's intended representation.
    decodedClaims = payload.toString('utf8');
    if (!Buffer.from(decodedClaims, 'utf8').equals(payload)) return failure('MALFORMED_PROOF');
    claims = JSON.parse(decodedClaims) as unknown;
    if (JSON.stringify(claims) !== decodedClaims) return failure('MALFORMED_PROOF');
  } catch { return failure('MALFORMED_PROOF'); }

  const keys = trustedKeys(trustedPublicKeysJson);
  if (!keys) return failure('INVALID_TRUST_CONFIG');
  const publicKey = keys.get(envelope.keyId);
  if (!publicKey) return failure('UNTRUSTED_KEY');
  try {
    if (!verify(null, Buffer.from(softwarePurchaseSigningInput(envelope.keyId, envelope.payload), 'utf8'), publicKey, signature)) return failure('INVALID_SIGNATURE');
  } catch { return failure('INVALID_SIGNATURE'); }
  if (!supportedClaims(claims)) return failure('UNSUPPORTED_CLAIMS');
  if (serializeSoftwarePurchaseClaims(claims) !== decodedClaims) return failure('MALFORMED_PROOF');
  return { state: 'verified', keyId: envelope.keyId, purchase: {
    purchaseId: claims.purchaseId, purchasedVersion: claims.purchasedVersion,
    issuedAt: claims.issuedAt, screenEntitlement: claims.screenEntitlement,
  } };
}
