'use client';

import { useState } from 'react';
import { PricingHero } from './PricingHero';
import { TierCards } from './TierCards';

/**
 * Wraps the hero + tier cards so they share a single billing-cycle state.
 * Everything below (custom builder, comparison table, FAQ) is independent
 * and stays as separate components.
 */
export function PricingPlanSection(): JSX.Element {
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  return (
    <>
      <PricingHero billingCycle={billingCycle} setBillingCycle={setBillingCycle} />
      <TierCards billingCycle={billingCycle} />
    </>
  );
}
