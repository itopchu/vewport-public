import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { serializeSoftwarePurchaseClaims, softwarePurchaseSigningInput } from '@vewport/shared-types';
import type { SoftwarePurchaseClaims, SoftwarePurchaseEnvelope } from '@vewport/shared-types';
import { verifySoftwarePurchaseProof } from '../software-purchase-proof.util';

const KEY_ID = 'synthetic-purchase-1';
const LIMIT = 8192;
const claims = (): SoftwarePurchaseClaims => ({
  format: 1,
  product: 'vewport',
  purchaseId: '12345678-1234-4234-8234-123456789abc',
  licenseeReference: '87654321-4321-4321-9321-abcdefabcdef',
  purchasedVersion: '1.23.456',
  issuedAt: '2026-11-05T01:00:00.000Z',
  screenEntitlement: 'unlimited',
});

function fixture() {
  const issuer = generateKeyPairSync('ed25519');
  const encodedPublic = issuer.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const trust = JSON.stringify({ [KEY_ID]: encodedPublic });
  function envelope(rawClaims = serializeSoftwarePurchaseClaims(claims()), id = KEY_ID, privateKey: KeyObject = issuer.privateKey): SoftwarePurchaseEnvelope {
    const payload = Buffer.from(rawClaims, 'utf8').toString('base64url');
    return { format: 'vewport-software-purchase-v1', keyId: id, payload,
      signature: sign(null, Buffer.from(softwarePurchaseSigningInput(id, payload), 'utf8'), privateKey).toString('base64url') };
  }
  return { issuer, trust, encodedPublic, envelope,
    verify: (proof = JSON.stringify(envelope()), trusted = trust, limit = LIMIT) => verifySoftwarePurchaseProof(proof, trusted, limit) };
}

describe('offline software purchase authenticity', () => {
  it('verifies a synthetic Ed25519 proof and returns only the public purchase projection', () => {
    const f = fixture();
    const result = f.verify();
    expect(result).toEqual({ state: 'verified', keyId: KEY_ID, purchase: {
      purchaseId: claims().purchaseId, purchasedVersion: claims().purchasedVersion,
      issuedAt: claims().issuedAt, screenEntitlement: 'unlimited',
    } });
    expect(JSON.stringify(result)).not.toContain(claims().licenseeReference);
    expect(result).not.toHaveProperty('payload');
    expect(result).not.toHaveProperty('signature');
    expect(result).not.toHaveProperty('licenseeReference');
  });

  it('serializes claims in fixed order and binds envelope format, key ID and payload', () => {
    const input = claims();
    expect(serializeSoftwarePurchaseClaims(input)).toBe('{"format":1,"product":"vewport","purchaseId":"12345678-1234-4234-8234-123456789abc","licenseeReference":"87654321-4321-4321-9321-abcdefabcdef","purchasedVersion":"1.23.456","issuedAt":"2026-11-05T01:00:00.000Z","screenEntitlement":"unlimited"}');
    expect(softwarePurchaseSigningInput('synthetic-key', 'e30')).toBe('vewport-software-purchase-v1\nsynthetic-key\ne30');
  });

  it('treats empty proof as unconfigured without requiring signing configuration', () => {
    expect(verifySoftwarePurchaseProof('', '', LIMIT)).toEqual({ state: 'not-configured' });
  });

  it.each(['1999-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z'])(
    'does not invent purchase/update expiry or a client-clock policy for %s', issuedAt => {
      const f = fixture();
      expect(f.verify(JSON.stringify(f.envelope(serializeSoftwarePurchaseClaims({ ...claims(), issuedAt }))))).toMatchObject({ state: 'verified', purchase: { issuedAt } });
    },
  );

  it('rejects altered signed payload even when the replacement claims are supported', () => {
    const f = fixture(), proof = f.envelope();
    proof.payload = Buffer.from(serializeSoftwarePurchaseClaims({ ...claims(), purchasedVersion: '1.23.457' })).toString('base64url');
    expect(f.verify(JSON.stringify(proof))).toEqual({ state: 'unverifiable', code: 'INVALID_SIGNATURE' });
  });

  it('rejects altered signature bytes', () => {
    const f = fixture(), proof = f.envelope(), signature = Buffer.from(proof.signature, 'base64url');
    signature[0] ^= 1; proof.signature = signature.toString('base64url');
    expect(f.verify(JSON.stringify(proof))).toEqual({ state: 'unverifiable', code: 'INVALID_SIGNATURE' });
  });

  it('binds the key ID even when two trusted IDs contain the same public key', () => {
    const f = fixture(), proof = f.envelope(); proof.keyId = 'synthetic-purchase-2';
    const trust = JSON.stringify({ [KEY_ID]: f.encodedPublic, 'synthetic-purchase-2': f.encodedPublic });
    expect(f.verify(JSON.stringify(proof), trust)).toEqual({ state: 'unverifiable', code: 'INVALID_SIGNATURE' });
  });

  it('rejects an untrusted key identity and a signature from another Ed25519 issuer', () => {
    const f = fixture(), proof = f.envelope(); proof.keyId = 'unknown-issuer';
    expect(f.verify(JSON.stringify(proof))).toEqual({ state: 'unverifiable', code: 'UNTRUSTED_KEY' });
    const other = generateKeyPairSync('ed25519');
    expect(f.verify(JSON.stringify(f.envelope(undefined, KEY_ID, other.privateKey)))).toEqual({ state: 'unverifiable', code: 'INVALID_SIGNATURE' });
  });

  it.each([
    { label: 'unsupported format', changes: { format: 2 } },
    { label: 'unsupported product', changes: { product: 'other-product' } },
    { label: 'finite screen entitlement', changes: { screenEntitlement: 100 } },
    { label: 'invented expiry', changes: { expiresAt: '2030-01-01T00:00:00.000Z' } },
    { label: 'caller-selected algorithm', changes: { algorithm: 'Ed25519' } },
    { label: 'uppercase purchase identity', changes: { purchaseId: '12345678-1234-4234-8234-123456789ABC' } },
    { label: 'wrong UUID version', changes: { licenseeReference: '87654321-4321-1321-9321-abcdefabcdef' } },
    { label: 'prerelease version', changes: { purchasedVersion: '1.2.3-beta.1' } },
    { label: 'version build metadata', changes: { purchasedVersion: '1.2.3+build' } },
    { label: 'leading zero version', changes: { purchasedVersion: '01.2.3' } },
    { label: 'missing version component', changes: { purchasedVersion: '1.2' } },
    { label: 'overlong stable version', changes: { purchasedVersion: '1.' + '2'.repeat(63) + '.3' } },
    { label: 'noncanonical timestamp', changes: { issuedAt: '2026-11-05T01:00:00Z' } },
    { label: 'invalid calendar date', changes: { issuedAt: '2026-02-30T01:00:00.000Z' } },
  ])('refuses $label despite a valid trusted signature', ({ changes }) => {
    const f = fixture();
    expect(f.verify(JSON.stringify(f.envelope(JSON.stringify({ ...claims(), ...changes }))))).toEqual({ state: 'unverifiable', code: 'UNSUPPORTED_CLAIMS' });
  });

  it('rejects missing claims fields after successful signature verification', () => {
    const f = fixture(), { licenseeReference: omitted, ...partial } = claims();
    void omitted;
    expect(f.verify(JSON.stringify(f.envelope(JSON.stringify(partial))))).toEqual({ state: 'unverifiable', code: 'UNSUPPORTED_CLAIMS' });
  });

  it('rejects duplicate claim fields, claim whitespace and reordered claims', () => {
    const f = fixture(), canonical = serializeSoftwarePurchaseClaims(claims());
    const reordered = JSON.stringify({ product: 'vewport', format: 1, purchaseId: claims().purchaseId,
      licenseeReference: claims().licenseeReference, purchasedVersion: claims().purchasedVersion,
      issuedAt: claims().issuedAt, screenEntitlement: 'unlimited' });
    for (const raw of [canonical.replace('{"format":1,', '{"format":1,"format":1,'), ' ' + canonical, reordered]) {
      expect(f.verify(JSON.stringify(f.envelope(raw)))).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
    }
  });

  it('rejects duplicate/unknown envelope fields, noncanonical envelopes and non-JSON input', () => {
    const f = fixture(), proof = f.envelope(), serialized = JSON.stringify(proof);
    const invalid = [serialized.replace('{"format":', '{"keyId":"duplicate", "format":'),
      JSON.stringify({ ...proof, privateKey: 'forbidden' }), JSON.stringify(proof, null, 2), 'null', '[]', 'not-json'];
    for (const value of invalid) expect(f.verify(value)).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
  });

  it('rejects noncanonical base64url padding, pad bits and wrong signature length', () => {
    const f = fixture(), proof = f.envelope();
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const badPadBits = proof.signature.slice(0, -1) + alphabet[alphabet.indexOf(proof.signature.at(-1) ?? '') + 1];
    for (const patch of [{ payload: proof.payload + '=' }, { signature: proof.signature + '=' }, { signature: badPadBits },
      { signature: Buffer.alloc(63).toString('base64url') }, { payload: '' }]) {
      expect(f.verify(JSON.stringify({ ...proof, ...patch }))).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
    }
  });

  it('rejects invalid UTF-8, BOM and invalid claim JSON even when signed', () => {
    const f = fixture();
    for (const bytes of [Buffer.from([0xff]), Buffer.from('\ufeff' + serializeSoftwarePurchaseClaims(claims())), Buffer.from('{')]) {
      const payload = bytes.toString('base64url');
      const proof = { format: 'vewport-software-purchase-v1', keyId: KEY_ID, payload,
        signature: sign(null, Buffer.from(softwarePurchaseSigningInput(KEY_ID, payload)), f.issuer.privateKey).toString('base64url') };
      expect(f.verify(JSON.stringify(proof))).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
    }
  });

  it('measures UTF-8 proof bytes before parsing and validates the configured ceiling', () => {
    const f = fixture();
    expect(f.verify('é'.repeat(300), f.trust, 512)).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
    const proof = JSON.stringify(f.envelope());
    expect(f.verify(proof, f.trust, Buffer.byteLength(proof))).toMatchObject({ state: 'verified' });
    expect(f.verify(proof, f.trust, Buffer.byteLength(proof) - 1)).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 65537]) expect(f.verify(proof, f.trust, value)).toEqual({ state: 'unverifiable', code: 'INVALID_TRUST_CONFIG' });
  });

  it('bounds and validates every trust-store entry, including unused entries', () => {
    const f = fixture();
    const tooMany = Object.fromEntries(Array.from({ length: 5 }, (_, index) => ['synthetic-key-' + index, f.encodedPublic]));
    const duplicate = '{"' + KEY_ID + '":"' + f.encodedPublic + '","' + KEY_ID + '":"' + f.encodedPublic + '"}';
    for (const trust of ['', '{}', 'null', '[]', ' '.repeat(8193), JSON.stringify(tooMany), duplicate,
      JSON.stringify({ [KEY_ID]: f.encodedPublic, invalid: 'not-a-public-key' }),
      JSON.stringify({ [KEY_ID]: f.encodedPublic + '=' }), JSON.stringify({ [KEY_ID]: 'A'.repeat(513) }),
      JSON.stringify({ [KEY_ID]: f.encodedPublic }, null, 2)]) {
      expect(f.verify(undefined, trust)).toEqual({ state: 'unverifiable', code: 'INVALID_TRUST_CONFIG' });
    }
    const four = Object.fromEntries(Array.from({ length: 3 }, (_, index) => ['rotated-' + index, f.encodedPublic]));
    expect(f.verify(undefined, JSON.stringify({ [KEY_ID]: f.encodedPublic, ...four }))).toMatchObject({ state: 'verified' });
  });

  it('refuses private keys, RSA keys and noncanonical DER in the trust configuration', () => {
    const f = fixture(), rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const encoded = [f.issuer.privateKey.export({ type: 'pkcs8', format: 'der' }),
      rsa.publicKey.export({ type: 'spki', format: 'der' }),
      Buffer.concat([f.issuer.publicKey.export({ type: 'spki', format: 'der' }), Buffer.from([0])])];
    for (const bytes of encoded) expect(f.verify(undefined, JSON.stringify({ [KEY_ID]: bytes.toString('base64url') }))).toEqual({ state: 'unverifiable', code: 'INVALID_TRUST_CONFIG' });
  });

  it.each(['Uppercase', '-leading', 'trailing-', 'double--dash', 'a\nb', 'a'.repeat(65), ''])('refuses invalid key identifier %j', id => {
    const f = fixture(), proof = { ...f.envelope(), keyId: id };
    expect(f.verify(JSON.stringify(proof))).toEqual({ state: 'unverifiable', code: 'MALFORMED_PROOF' });
    expect(f.verify(undefined, JSON.stringify({ [id]: f.encodedPublic }))).toEqual({ state: 'unverifiable', code: 'INVALID_TRUST_CONFIG' });
    expect(() => softwarePurchaseSigningInput(id, 'e30')).toThrow('Invalid software purchase signing input');
  });

  it('uses own trusted entries rather than inherited object properties', () => {
    const f = fixture(), proof = { ...f.envelope(), keyId: 'constructor' };
    expect(f.verify(JSON.stringify(proof))).toEqual({ state: 'unverifiable', code: 'UNTRUSTED_KEY' });
  });
});
