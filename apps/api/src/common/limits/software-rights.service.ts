import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CORE_SOFTWARE_VERSION } from '@vewport/shared-types';
import type { SoftwareRightsSnapshot } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { verifySoftwarePurchaseProof } from '../../modules/billing/software-purchase-proof.util';

const MB = 1024 * 1024;
const MAX_STORAGE_MB = Math.floor(Number.MAX_SAFE_INTEGER / MB);

/**
 * Immutable installation policy. Operator changes require an API restart;
 * neither hosting webhooks nor request/session state can activate these rights.
 * Explicit self-deployment protects local content even when proof is unavailable:
 * authenticity refusal must never authorize hosting-driven local destruction.
 */
@Injectable()
export class SoftwareRightsService {
  private readonly snapshot: Readonly<SoftwareRightsSnapshot>;

  constructor(config: ConfigService<EnvConfig, true>) {
    const enabled: unknown = config.get('SOFTWARE_SELF_DEPLOYED_ENABLED', { infer: true });
    const initial: SoftwareRightsSnapshot = {
      profile: enabled === true ? 'self-deployed' : 'legacy',
      status: 'disabled', coreVersion: CORE_SOFTWARE_VERSION, purchasedVersion: null,
      commercialScreens: 'legacy', operationalStorageMb: null,
    };
    if (enabled !== true) {
      if (enabled !== false && enabled !== undefined) initial.status = 'invalid-configuration';
      this.snapshot = Object.freeze(initial);
      return;
    }

    const storageMb: unknown = config.get('SOFTWARE_SELF_DEPLOYED_STORAGE_MB', { infer: true });
    if (typeof storageMb !== 'number' || !Number.isSafeInteger(storageMb) || storageMb <= 0 || storageMb > MAX_STORAGE_MB) {
      this.snapshot = Object.freeze({ ...initial, status: 'invalid-configuration' });
      return;
    }
    const proof: unknown = config.get('SOFTWARE_PURCHASE_PROOF', { infer: true });
    if (proof === undefined || proof === '') {
      this.snapshot = Object.freeze({ ...initial, status: 'missing-proof' });
      return;
    }
    const trusted: unknown = config.get('SOFTWARE_PURCHASE_PUBLIC_KEYS', { infer: true });
    const maximumBytes: unknown = config.get('SOFTWARE_PURCHASE_PROOF_MAX_BYTES', { infer: true });
    if (typeof proof !== 'string' || typeof trusted !== 'string' || typeof maximumBytes !== 'number') {
      this.snapshot = Object.freeze({ ...initial, status: 'invalid-configuration' });
      return;
    }
    const verified = verifySoftwarePurchaseProof(proof, trusted, maximumBytes);
    if (verified.state !== 'verified') {
      this.snapshot = Object.freeze({ ...initial,
        status: verified.state === 'not-configured' ? 'missing-proof'
          : verified.code === 'INVALID_TRUST_CONFIG' ? 'invalid-configuration' : 'unverifiable-proof' });
      return;
    }
    if (verified.purchase.purchasedVersion !== CORE_SOFTWARE_VERSION) {
      this.snapshot = Object.freeze({ ...initial, status: 'version-mismatch', purchasedVersion: verified.purchase.purchasedVersion });
      return;
    }
    this.snapshot = Object.freeze({ ...initial, status: 'active', purchasedVersion: verified.purchase.purchasedVersion,
      commercialScreens: 'unlimited', operationalStorageMb: storageMb });
  }

  getSnapshot(): SoftwareRightsSnapshot { return { ...this.snapshot }; }

  hasPurchasedVersion(): boolean { return this.snapshot.status === 'active'; }

  isSelfDeployed(): boolean { return this.snapshot.profile === 'self-deployed'; }

  protectsLocalContent(): boolean { return this.isSelfDeployed(); }

  effectiveScreenLimit(legacy: number): number {
    return this.hasPurchasedVersion() ? Number.MAX_SAFE_INTEGER : legacy;
  }

  effectiveStorageMb(legacy: number): number {
    return this.hasPurchasedVersion() && this.snapshot.operationalStorageMb !== null
      ? this.snapshot.operationalStorageMb : legacy;
  }
}
