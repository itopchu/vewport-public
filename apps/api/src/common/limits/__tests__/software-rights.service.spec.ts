import type { ConfigService } from '@nestjs/config';
import { generateKeyPairSync, sign } from 'node:crypto';
import { CORE_SOFTWARE_VERSION, serializeSoftwarePurchaseClaims, softwarePurchaseSigningInput } from '@vewport/shared-types';
import type { SoftwarePurchaseEnvelope, SoftwareRightsSnapshot } from '@vewport/shared-types';
import type { EnvConfig } from '../../../config/app.config';
import { SoftwareRightsService } from '../software-rights.service';

function fixture(purchasedVersion: string = CORE_SOFTWARE_VERSION) {
  const issuer = generateKeyPairSync('ed25519'), keyId = 'synthetic-rights-1';
  const claims = { format: 1 as const, product: 'vewport' as const,
    purchaseId: '12345678-1234-4234-8234-123456789abc', licenseeReference: '87654321-4321-4321-9321-abcdefabcdef',
    purchasedVersion, issuedAt: '2010-01-01T00:00:00.000Z', screenEntitlement: 'unlimited' as const };
  const payload = Buffer.from(serializeSoftwarePurchaseClaims(claims)).toString('base64url');
  const envelope: SoftwarePurchaseEnvelope = { format: 'vewport-software-purchase-v1', keyId, payload,
    signature: sign(null, Buffer.from(softwarePurchaseSigningInput(keyId, payload)), issuer.privateKey).toString('base64url') };
  const publicKey = issuer.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const values: Record<string, unknown> = { SOFTWARE_SELF_DEPLOYED_ENABLED: true, SOFTWARE_SELF_DEPLOYED_STORAGE_MB: 100,
    SOFTWARE_PURCHASE_PROOF: JSON.stringify(envelope), SOFTWARE_PURCHASE_PUBLIC_KEYS: JSON.stringify({ [keyId]: publicKey }),
    SOFTWARE_PURCHASE_PROOF_MAX_BYTES: 8192 };
  const get = jest.fn((key: string) => values[key]);
  const config = { get } as unknown as ConfigService<EnvConfig, true>;
  return { values, claims, envelope, publicKey, get, make: () => new SoftwareRightsService(config) };
}

function inactive(service: SoftwareRightsService, status: SoftwareRightsSnapshot['status'], selfDeployed = true): void {
  expect(service.getSnapshot()).toMatchObject({ profile: selfDeployed ? 'self-deployed' : 'legacy', status,
    coreVersion: CORE_SOFTWARE_VERSION, commercialScreens: 'legacy', operationalStorageMb: null });
  expect(service.hasPurchasedVersion()).toBe(false);
  expect(service.isSelfDeployed()).toBe(selfDeployed);
  expect(service.protectsLocalContent()).toBe(selfDeployed);
  expect(service.effectiveScreenLimit(7)).toBe(7);
  expect(service.effectiveStorageMb(321)).toBe(321);
}

describe('immutable startup self-deployed software rights', () => {
  it('uses the compile-time core candidate version rather than an environment or proof value', () => {
    expect(CORE_SOFTWARE_VERSION).toBe('0.0.1');
    const f = fixture(); f.values.APP_VERSION = '9.9.9'; f.values.VITE_APP_VERSION = '8.8.8';
    const service = f.make(); expect(service.getSnapshot().coreVersion).toBe('0.0.1'); expect(service.hasPurchasedVersion()).toBe(true);
    expect(f.get).not.toHaveBeenCalledWith('APP_VERSION', expect.anything());
    expect(f.get).not.toHaveBeenCalledWith('VITE_APP_VERSION', expect.anything());
  });

  it.each([false, undefined])('keeps legacy rights disabled for a missing/default-off flag %s', enabled => {
    const f = fixture(); f.values.SOFTWARE_SELF_DEPLOYED_ENABLED = enabled;
    inactive(f.make(), 'disabled', false);
    expect(f.get).not.toHaveBeenCalledWith('SOFTWARE_PURCHASE_PROOF', expect.anything());
  });

  it('activates only exact-version signed rights with a finite operator storage budget', () => {
    const service = fixture().make();
    expect(service.getSnapshot()).toEqual({ profile: 'self-deployed', status: 'active', coreVersion: '0.0.1', purchasedVersion: '0.0.1',
      commercialScreens: 'unlimited', operationalStorageMb: 100 });
    expect(service.hasPurchasedVersion()).toBe(true); expect(service.isSelfDeployed()).toBe(true); expect(service.protectsLocalContent()).toBe(true);
    expect(service.effectiveScreenLimit(1)).toBe(Number.MAX_SAFE_INTEGER);
    expect(service.effectiveStorageMb(5000)).toBe(100);
  });

  it.each(['0.0.0', '0.0.2', '1.20.9'])('does not invent older/newer/compatible-version eligibility for %s', version => {
    const service = fixture(version).make(); inactive(service, 'version-mismatch');
    expect(service.getSnapshot().purchasedVersion).toBe(version);
  });

  it.each(['', undefined])('protects local content while missing proof %s denies uncapped features', proof => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_PROOF = proof; inactive(f.make(), 'missing-proof');
  });

  it('rejects a tampered signature while still protecting the selected local profile', () => {
    const f = fixture(), signature = Buffer.from(f.envelope.signature, 'base64url'); signature[0] ^= 1;
    f.values.SOFTWARE_PURCHASE_PROOF = JSON.stringify({ ...f.envelope, signature: signature.toString('base64url') });
    inactive(f.make(), 'unverifiable-proof');
  });

  it('rejects an untrusted key and malformed proof without calling them purchased', () => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_PROOF = JSON.stringify({ ...f.envelope, keyId: 'unknown-issuer' });
    inactive(f.make(), 'unverifiable-proof');
    f.values.SOFTWARE_PURCHASE_PROOF = 'not-json'; inactive(f.make(), 'unverifiable-proof');
  });

  it('reports invalid trust configuration as configuration failure without exposing it', () => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_PUBLIC_KEYS = 'private-config-sentinel';
    const service = f.make(); inactive(service, 'invalid-configuration');
    expect(JSON.stringify(service.getSnapshot())).not.toContain('private-config-sentinel');
  });

  it.each([0, 65537, Number.NaN, '8192', undefined])('fails closed for invalid proof verification budget %s', maximumBytes => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_PROOF_MAX_BYTES = maximumBytes;
    inactive(f.make(), 'invalid-configuration');
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER,
    Math.floor(Number.MAX_SAFE_INTEGER / (1024 * 1024)) + 1, '100', undefined])(
    'fails closed for invalid or unbounded storage budget %s', storage => {
      const f = fixture(); f.values.SOFTWARE_SELF_DEPLOYED_STORAGE_MB = storage; inactive(f.make(), 'invalid-configuration');
    },
  );

  it('accepts a positive finite budget only while its byte conversion remains safe', () => {
    const f = fixture(), maximum = Math.floor(Number.MAX_SAFE_INTEGER / (1024 * 1024));
    f.values.SOFTWARE_SELF_DEPLOYED_STORAGE_MB = maximum;
    const service = f.make(); expect(service.hasPurchasedVersion()).toBe(true); expect(service.effectiveStorageMb(1)).toBe(maximum);
    expect(Number.isSafeInteger(service.effectiveStorageMb(1) * 1024 * 1024)).toBe(true);
  });

  it.each(['true', 1, null])('does not treat an unparsed flag %s as explicit self-deployment', enabled => {
    const f = fixture(); f.values.SOFTWARE_SELF_DEPLOYED_ENABLED = enabled; inactive(f.make(), 'invalid-configuration', false);
  });

  it('keeps active storage and screen rights independent of legacy hosting caps and expiry', () => {
    const f = fixture(); f.values.plan = 'free'; f.values.freeExpiresAt = '2000-01-01T00:00:00.000Z'; f.values.stripeSubscriptionId = null;
    const service = f.make();
    for (const legacy of [0, 1, 4, 5000, Number.MAX_SAFE_INTEGER]) {
      expect(service.effectiveScreenLimit(legacy)).toBe(Number.MAX_SAFE_INTEGER);
      expect(service.effectiveStorageMb(legacy)).toBe(100);
    }
    expect(service.hasPurchasedVersion()).toBe(true);
    expect(f.get.mock.calls.map(([key]) => key)).not.toContain('plan');
    expect(f.get.mock.calls.map(([key]) => key)).not.toContain('freeExpiresAt');
  });

  it('leaves caller plan arguments unchanged when rights are disabled', () => {
    const f = fixture(); f.values.SOFTWARE_SELF_DEPLOYED_ENABLED = false;
    const service = f.make(), original = { maxScreens: 2, maxStorage: 5000 };
    expect(service.effectiveScreenLimit(original.maxScreens)).toBe(2); expect(service.effectiveStorageMb(original.maxStorage)).toBe(5000);
    expect(original).toEqual({ maxScreens: 2, maxStorage: 5000 });
  });

  it('requires a new service/API startup to observe any operator configuration change', () => {
    const f = fixture(), service = f.make(), original = service.getSnapshot(), readsAtStartup = f.get.mock.calls.length;
    f.values.SOFTWARE_SELF_DEPLOYED_ENABLED = false; f.values.SOFTWARE_PURCHASE_PROOF = '';
    f.values.SOFTWARE_PURCHASE_PUBLIC_KEYS = '{}'; f.values.SOFTWARE_SELF_DEPLOYED_STORAGE_MB = 200;
    expect(service.getSnapshot()).toEqual(original); expect(service.hasPurchasedVersion()).toBe(true);
    expect(service.effectiveScreenLimit(1)).toBe(Number.MAX_SAFE_INTEGER); expect(service.effectiveStorageMb(5000)).toBe(100);
    expect(service.protectsLocalContent()).toBe(true); expect(f.get.mock.calls.length).toBe(readsAtStartup);
    inactive(f.make(), 'disabled', false);
  });

  it('does not hot-activate a disabled startup when configuration becomes valid', () => {
    const f = fixture(); f.values.SOFTWARE_SELF_DEPLOYED_ENABLED = false; const service = f.make();
    f.values.SOFTWARE_SELF_DEPLOYED_ENABLED = true; inactive(service, 'disabled', false);
    expect(f.make().hasPurchasedVersion()).toBe(true);
  });

  it('returns an independent public copy without issuer licensee purchase or proof identifiers', () => {
    const f = fixture(), service = f.make(), copy = service.getSnapshot();
    copy.profile = 'legacy'; copy.status = 'disabled'; copy.operationalStorageMb = 9999;
    expect(service.getSnapshot()).toMatchObject({ profile: 'self-deployed', status: 'active', operationalStorageMb: 100 });
    const serialized = JSON.stringify(service.getSnapshot());
    for (const privateValue of [f.claims.purchaseId, f.claims.licenseeReference, f.publicKey, f.values.SOFTWARE_PURCHASE_PROOF]) expect(serialized).not.toContain(privateValue);
    expect(service.getSnapshot()).not.toHaveProperty('keyId'); expect(service.getSnapshot()).not.toHaveProperty('proof');
  });
});
