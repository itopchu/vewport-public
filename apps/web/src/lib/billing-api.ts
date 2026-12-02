import type {
  BillingInvoice,
  BillingSubscription,
  SoftwareRightsSnapshot,
  SoftwareHostingStatus,
} from '@vewport/shared-types';
import { apiGet, apiPost } from './api-client';
import type { ApiAuthContext } from './api-client';

export async function fetchSoftwareRights(signal?: AbortSignal, expectedAuthContext?: ApiAuthContext): Promise<SoftwareRightsSnapshot> {
  return apiGet<SoftwareRightsSnapshot>('/billing/software-rights', { signal, expectedAuthContext });
}

export async function fetchSoftwareHostingStatus(signal?: AbortSignal, expectedAuthContext?: ApiAuthContext): Promise<SoftwareHostingStatus> {
  return apiGet<SoftwareHostingStatus>('/billing/software-hosting-status', { signal, expectedAuthContext });
}

export interface CheckoutSessionResponse {
  id: string;
  url: string;
  priceId: string;
}

export interface InvoicesResponse {
  invoices: BillingInvoice[];
}

export async function fetchSubscription(): Promise<BillingSubscription> {
  return apiGet<BillingSubscription>('/billing/subscription');
}

export async function fetchInvoices(): Promise<BillingInvoice[]> {
  const res = await apiGet<InvoicesResponse>('/billing/invoices');
  return res.invoices;
}

export async function startCheckout(
  priceId: string,
  successUrl?: string,
  cancelUrl?: string,
): Promise<CheckoutSessionResponse> {
  return apiPost<CheckoutSessionResponse>('/billing/checkout', {
    priceId,
    successUrl,
    cancelUrl,
  });
}

/**
 * Starts a self-serve Custom-tier checkout. The server recomputes the
 * price + Stripe line-item quantities from {@link CUSTOM_PRICING}; the
 * `screens` we pass is advisory and is re-validated server-side
 * (screens ≥ 1). Each screen-unit bundles 1 screen + 5 GB. Team
 * membership is unlimited and never billed.
 */
export async function startCustomCheckout(
  screens: number,
  successUrl?: string,
  cancelUrl?: string,
): Promise<CheckoutSessionResponse> {
  return apiPost<CheckoutSessionResponse>('/billing/checkout/custom', {
    screens,
    successUrl,
    cancelUrl,
  });
}

export async function openCustomerPortal(returnUrl?: string): Promise<{ url: string }> {
  return apiPost<{ url: string }>('/billing/portal', { returnUrl });
}
