import { Injectable } from '@nestjs/common';
import {
  KioskPaymentStatus,
  PaymentProviderKind,
  type PaymentProvider,
  type PaymentResult,
} from '@vewport/shared-types';

/**
 * The only payment provider that ships today. Vewport is display + ordering
 * only — payment is handed off to the store's existing till — so every call
 * resolves to {@link KioskPaymentStatus.NONE} with a client-safe explanation.
 *
 * This is a complete, intentional strategy (not a stub): the order flow always
 * has a provider to call, and a real Stripe Terminal / Adyen / Tap-to-Pay
 * provider can be added later under its own {@link PaymentProviderKind} and
 * registered in {@link PaymentProviderRegistry} without touching order code.
 */
@Injectable()
export class NoopPaymentProvider implements PaymentProvider {
  readonly kind = PaymentProviderKind.NONE;

  private unsupported(): PaymentResult {
    return {
      status: KioskPaymentStatus.NONE,
      providerRef: null,
      message: 'Payment is not configured — collect payment at the till.',
    };
  }

  async createIntent(): Promise<PaymentResult> {
    return this.unsupported();
  }

  async capture(): Promise<PaymentResult> {
    return this.unsupported();
  }

  async cancel(): Promise<PaymentResult> {
    return this.unsupported();
  }

  async refund(): Promise<PaymentResult> {
    return this.unsupported();
  }
}
