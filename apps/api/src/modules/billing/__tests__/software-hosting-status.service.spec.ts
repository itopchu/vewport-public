import { BadRequestException, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateKeyPairSync, sign } from 'node:crypto';
import { OrgPlan, serializeSoftwarePurchaseClaims, softwarePurchaseSigningInput } from '@vewport/shared-types';
import type { Repository } from 'typeorm';
import type { EnvConfig } from '../../../config/app.config';
import { Organization } from '../../organizations/entities/organization.entity';
import { SoftwareHostingStatusService } from '../software-hosting-status.service';

const orgId = '12345678-1234-4234-8234-123456789abc';
function fixture() {
  const pair = generateKeyPairSync('ed25519'), keyId = 'owned-proof-status';
  const payload = Buffer.from(serializeSoftwarePurchaseClaims({ format: 1, product: 'vewport', purchaseId: orgId,
    licenseeReference: '87654321-4321-4321-9321-abcdefabcdef', purchasedVersion: '1.20.9',
    issuedAt: '2010-01-01T00:00:00.000Z', screenEntitlement: 'unlimited' })).toString('base64url');
  const proof = JSON.stringify({ format: 'vewport-software-purchase-v1', keyId, payload,
    signature: sign(null, Buffer.from(softwarePurchaseSigningInput(keyId, payload)), pair.privateKey).toString('base64url') });
  const values: Record<string, unknown> = { SOFTWARE_PURCHASE_STATUS_ENABLED: true, SOFTWARE_PURCHASE_PROOF: proof,
    SOFTWARE_PURCHASE_PUBLIC_KEYS: JSON.stringify({ [keyId]: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') }), SOFTWARE_PURCHASE_PROOF_MAX_BYTES: 8192 };
  const organization: Organization = Object.assign(new Organization(), { id: orgId, plan: OrgPlan.PROFESSIONAL, stripeSubscriptionId: 'sub_owned',
    freeExpiresAt: null, createdAt: new Date('2010-01-01T00:00:00.000Z'), pastDueSince: null });
  const repository = { findOne: jest.fn<Promise<Organization | null>, [unknown]>(async () => organization) };
  const config = { get: (key: string) => values[key] } as unknown as ConfigService<EnvConfig, true>;
  return { values, organization, repository, proof, service: new SoftwareHostingStatusService(repository as unknown as Repository<Organization>, config) };
}

describe('software proof and separate persisted hosting status', () => {
  it('keeps the default-off surface unavailable without reading workspace data', async () => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_STATUS_ENABLED = false;
    await expect(f.service.getStatus(orgId)).rejects.toBeInstanceOf(NotFoundException);
    expect(f.repository.findOne).not.toHaveBeenCalled();
  });

  it('validates the workspace identity before database input', async () => {
    const f = fixture(); await expect(f.service.getStatus('invalid')).rejects.toBeInstanceOf(BadRequestException);
    expect(f.repository.findOne).not.toHaveBeenCalled();
  });

  it('uses only the selected workspace row and projects no customer/subscription/proof secrets', async () => {
    const f = fixture(), result = await f.service.getStatus(orgId);
    expect(f.repository.findOne).toHaveBeenCalledWith({ where: { id: orgId }, select: {
      id: true, plan: true, stripeSubscriptionId: true, freeExpiresAt: true, createdAt: true, pastDueSince: true,
    } });
    expect(result.software.state).toBe('verified'); expect(result.verificationScope).toBe('purchase-proof-authenticity');
    const serialized = JSON.stringify(result); expect(serialized).not.toContain('sub_owned'); expect(serialized).not.toContain(f.proof);
    expect(serialized).not.toContain('87654321-4321-4321-9321-abcdefabcdef');
    expect(result.hosting).toEqual({ source: 'database', plan: OrgPlan.PROFESSIONAL, subscriptionPresent: true, freeExpiresAt: null, freeExpired: false, pastDueSince: null });
  });

  it('preserves proof identity across cancellation and expired legacy free access without inventing activation', async () => {
    const f = fixture(), before = await f.service.getStatus(orgId);
    f.organization.plan = OrgPlan.FREE; f.organization.stripeSubscriptionId = null; f.organization.freeExpiresAt = new Date('2010-02-01T00:00:00.000Z');
    const after = await f.service.getStatus(orgId);
    expect(after.software).toEqual(before.software); expect(after.hosting.freeExpired).toBe(true); expect(after.hosting.subscriptionPresent).toBe(false);
    expect(after.verificationScope).toBe('purchase-proof-authenticity');
  });

  it('does not infer ownership from a paid hosting plan when proof is absent', async () => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_PROOF = '';
    expect((await f.service.getStatus(orgId)).software).toEqual({ state: 'not-configured' });
  });

  it('returns static proof/configuration diagnostics without echoing operator material', async () => {
    const f = fixture(); f.values.SOFTWARE_PURCHASE_PUBLIC_KEYS = 'private-config-sentinel';
    const result = await f.service.getStatus(orgId);
    expect(result.software).toEqual({ state: 'unverifiable', code: 'INVALID_TRUST_CONFIG' });
    expect(JSON.stringify(result)).not.toContain('private-config-sentinel');
  });

  it('refuses an unavailable workspace before exposing purchase metadata', async () => {
    const f = fixture(); f.repository.findOne.mockResolvedValue(null);
    await expect(f.service.getStatus(orgId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sanitizes both public and logged unexpected storage failures', async () => {
    const f = fixture(), log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    f.repository.findOne.mockRejectedValue(new Error('private-driver-sentinel'));
    try {
      await expect(f.service.getStatus(orgId)).rejects.toBeInstanceOf(InternalServerErrorException);
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-driver-sentinel');
      expect(log).toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });
});
