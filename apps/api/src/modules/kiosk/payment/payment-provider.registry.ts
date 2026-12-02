import { Injectable, Logger } from '@nestjs/common';
import {
  PaymentProviderKind,
  type PaymentProvider,
} from '@vewport/shared-types';
import { NoopPaymentProvider } from './noop-payment.provider';

/**
 * Resolves a {@link PaymentProvider} by {@link PaymentProviderKind}. Today the
 * only registered provider is the {@link NoopPaymentProvider} (kind NONE); a
 * future Stripe Terminal / Adyen / Tap-to-Pay provider registers here and the
 * order flow resolves it through {@link resolve} with no other change. An
 * unknown kind falls back to the no-op provider so the order flow can never be
 * left without a provider to call.
 */
@Injectable()
export class PaymentProviderRegistry {
  private readonly logger = new Logger(PaymentProviderRegistry.name);
  private readonly providers = new Map<PaymentProviderKind, PaymentProvider>();
  private readonly fallback: PaymentProvider;

  constructor(noop: NoopPaymentProvider) {
    this.fallback = noop;
    this.register(noop);
  }

  register(provider: PaymentProvider): void {
    this.providers.set(provider.kind, provider);
  }

  /** The provider for `kind`, or the no-op fallback when none is registered. */
  resolve(kind: PaymentProviderKind): PaymentProvider {
    const provider = this.providers.get(kind);
    if (provider) {
      return provider;
    }
    if (kind !== PaymentProviderKind.NONE) {
      this.logger.warn(
        'No payment provider registered for kind "' +
          kind +
          '"; falling back to no-op (collect at the till).',
      );
    }
    return this.fallback;
  }

  /** The provider used when an order carries no explicit payment provider. */
  default(): PaymentProvider {
    return this.fallback;
  }
}
