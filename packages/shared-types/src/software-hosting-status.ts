import type { OrgPlan } from './enums';
import type { SoftwarePurchaseVerification } from './software-purchase';

/** Authenticity and persisted hosting metadata are independent read results. */
export interface SoftwareHostingStatus {
  verificationScope: 'purchase-proof-authenticity';
  software: SoftwarePurchaseVerification;
  hosting: {
    source: 'database';
    plan: OrgPlan;
    /** Presence of a saved subscription reference does not establish provider access. */
    subscriptionPresent: boolean;
    freeExpiresAt: string | null;
    freeExpired: boolean;
    pastDueSince: string | null;
  };
}
