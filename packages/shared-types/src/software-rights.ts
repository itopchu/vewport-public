/** Startup-derived rights, independent of persisted hosting subscription state. */
export interface SoftwareRightsSnapshot {
  profile: 'legacy' | 'self-deployed';
  status: 'disabled' | 'missing-proof' | 'unverifiable-proof' | 'version-mismatch' | 'active' | 'invalid-configuration';
  coreVersion: string;
  purchasedVersion: string | null;
  commercialScreens: 'legacy' | 'unlimited';
  /** Finite operator storage budget, in the existing API's MB units. */
  operationalStorageMb: number | null;
}
