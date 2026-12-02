/** Offline purchase authenticity only; no activation or commercial expiry policy. */
export interface SoftwarePurchaseClaims {
  format: 1;
  product: 'vewport';
  purchaseId: string;
  licenseeReference: string;
  purchasedVersion: string;
  issuedAt: string;
  screenEntitlement: 'unlimited';
}

export interface SoftwarePurchaseEnvelope {
  format: 'vewport-software-purchase-v1';
  keyId: string;
  payload: string;
  signature: string;
}

/** Callers validate claims before serializing; field order is part of the signature. */
export function serializeSoftwarePurchaseClaims(claims: SoftwarePurchaseClaims): string {
  return JSON.stringify({
    format: claims.format,
    product: claims.product,
    purchaseId: claims.purchaseId,
    licenseeReference: claims.licenseeReference,
    purchasedVersion: claims.purchasedVersion,
    issuedAt: claims.issuedAt,
    screenEntitlement: claims.screenEntitlement,
  });
}

/** Bind key selection and envelope version as well as the canonical payload. */
export function softwarePurchaseSigningInput(keyId: string, payload: string): string {
  if (keyId.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(keyId)
    || payload.length === 0 || payload.length > 65536 || !/^[A-Za-z0-9_-]+$/.test(payload)) {
    throw new Error('Invalid software purchase signing input');
  }
  return 'vewport-software-purchase-v1\n' + keyId + '\n' + payload;
}

export type SoftwarePurchaseVerification =
  | { state: 'not-configured' }
  | { state: 'unverifiable'; code: 'MALFORMED_PROOF' | 'UNTRUSTED_KEY' | 'INVALID_TRUST_CONFIG' | 'INVALID_SIGNATURE' | 'UNSUPPORTED_CLAIMS' }
  | {
    state: 'verified';
    keyId: string;
    purchase: {
      purchaseId: string;
      purchasedVersion: string;
      issuedAt: string;
      screenEntitlement: 'unlimited';
    };
  };
