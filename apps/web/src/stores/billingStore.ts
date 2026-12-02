'use client';

import { create } from 'zustand';
import {
  type BillingPlan,
  type BillingSubscription,
  type FreePeriodExpiredError,
  type OrgSuspendedError,
  type PlanLimitError,
} from '@vewport/shared-types';

interface BillingState {
  subscription: BillingSubscription | null;
  setSubscription: (sub: BillingSubscription | null) => void;

  /** Global UpgradePrompt modal — triggered by a 403 PLAN_LIMIT_EXCEEDED. */
  upgradePrompt: PlanLimitError | null;
  showUpgradePrompt: (payload: PlanLimitError) => void;
  dismissUpgradePrompt: () => void;

  /**
   * Global FREE_PERIOD_EXPIRED upgrade WALL — triggered by a 403 whose body
   * carries `code === 'FREE_PERIOD_EXPIRED'` (a FREE org's 3-month period has
   * lapsed). Distinct from the soft quota prompt: this is a hard block.
   */
  freePeriodWall: FreePeriodExpiredError | null;
  showFreePeriodWall: (payload: FreePeriodExpiredError) => void;
  dismissFreePeriodWall: () => void;

  /**
   * Global ORG_SUSPENDED wall — triggered by a 403 whose body carries
   * `code === 'ORG_SUSPENDED'` (the active org was suspended by platform
   * moderation; EVERY org-scoped request is blocked). Not billing, but it
   * lives here because this store hosts the global "wall" surfaces that
   * the api-client listeners feed (see `UpgradePromptHost`).
   */
  orgSuspendedWall: OrgSuspendedError | null;
  showOrgSuspendedWall: (payload: OrgSuspendedError) => void;
  dismissOrgSuspendedWall: () => void;

  /** Used when the /billing page is opened via `?suggested=<plan>` deep-link. */
  suggestedPlan: BillingPlan | null;
  setSuggestedPlan: (plan: BillingPlan | null) => void;
}

export const useBillingStore = create<BillingState>((set) => ({
  subscription: null,
  setSubscription: (subscription) => set({ subscription }),

  upgradePrompt: null,
  showUpgradePrompt: (upgradePrompt) => set({ upgradePrompt }),
  dismissUpgradePrompt: () => set({ upgradePrompt: null }),

  freePeriodWall: null,
  showFreePeriodWall: (freePeriodWall) => set({ freePeriodWall }),
  dismissFreePeriodWall: () => set({ freePeriodWall: null }),

  orgSuspendedWall: null,
  showOrgSuspendedWall: (orgSuspendedWall) => set({ orgSuspendedWall }),
  dismissOrgSuspendedWall: () => set({ orgSuspendedWall: null }),

  suggestedPlan: null,
  setSuggestedPlan: (suggestedPlan) => set({ suggestedPlan }),
}));
