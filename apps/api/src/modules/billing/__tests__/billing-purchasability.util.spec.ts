import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../../config/app.config';
import {
  CHECKOUT_PRICE_ENV_KEYS,
  isCheckoutPurchasable,
} from '../billing-purchasability.util';

/**
 * The purchasability predicate that arms/suppresses the free-period lock in
 * TenantGuard and PlayerConfigBuilder. Purely config-derived: purchasable iff
 * at least one checkout price id is configured. BILLING_STUB_MODE is
 * deliberately irrelevant (stub checkout still "sells" with prices set).
 */

function configOf(env: Record<string, unknown>): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string) => env[key]),
  } as unknown as ConfigService<EnvConfig, true>;
}

describe('isCheckoutPurchasable', () => {
  it('is false when NO checkout price is configured (billing dark)', () => {
    expect(isCheckoutPurchasable(configOf({}))).toBe(false);
  });

  it.each(CHECKOUT_PRICE_ENV_KEYS)(
    'is true when only %s is configured',
    (key) => {
      expect(isCheckoutPurchasable(configOf({ [key]: 'price_x' }))).toBe(true);
    },
  );

  it('ignores empty / whitespace-only price values', () => {
    expect(
      isCheckoutPurchasable(
        configOf({ BILLING_PRICE_STARTER: '', BILLING_PRICE_PROFESSIONAL: '   ' }),
      ),
    ).toBe(false);
  });

  it('ignores non-string junk values defensively', () => {
    expect(
      isCheckoutPurchasable(configOf({ BILLING_PRICE_STARTER: false })),
    ).toBe(false);
  });

  it('is NOT flipped by BILLING_STUB_MODE — prices-configured is the signal', () => {
    // Stub mode ON but a price configured: the stub checkout still completes,
    // so the org has a way out of the lock → purchasable.
    expect(
      isCheckoutPurchasable(
        configOf({ BILLING_STUB_MODE: true, BILLING_PRICE_STARTER: 'price_x' }),
      ),
    ).toBe(true);
    // Stub mode OFF but no prices: nothing to check out onto → unpurchasable.
    expect(isCheckoutPurchasable(configOf({ BILLING_STUB_MODE: false }))).toBe(false);
  });

  it('does NOT count the screen add-on or custom seat prices (not upgrade paths)', () => {
    expect(
      isCheckoutPurchasable(
        configOf({
          BILLING_PRICE_SCREEN_ADDON: 'price_addon',
          BILLING_PRICE_CUSTOM_SEAT: 'price_seat',
        }),
      ),
    ).toBe(false);
  });

  it('counts the custom SCREEN price (self-serve custom checkout is a real upgrade path)', () => {
    expect(
      isCheckoutPurchasable(configOf({ BILLING_PRICE_CUSTOM_SCREEN: 'price_scr' })),
    ).toBe(true);
  });
});
