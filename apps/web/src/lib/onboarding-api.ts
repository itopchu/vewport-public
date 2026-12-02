import type {
  ClearSamplesResult,
  ClearWorkspaceResult,
  CompleteOnboardingResult,
  FeatureUsage,
  OnboardingProfile,
  OnboardingState,
  WidgetShowcaseResult,
} from '@vewport/shared-types';
import { apiGet, apiPost } from './api-client';

/**
 * Typed client for the first-run onboarding endpoints. Mirrors the
 * per-resource client style of `designs-api.ts` / `playlists-api.ts`:
 * thin wrappers over the shared {@link apiGet}/{@link apiPost} helpers,
 * which inject Authorization + X-Org-Id and unwrap the standard
 * `ApiSuccessResponse<T>` envelope.
 *
 * All four endpoints are JwtAuthGuard + TenantGuard and restricted to the
 * org OWNER server-side; the web launcher additionally gates the dialog on
 * the active org's role so a non-owner never fires `complete`/`skip`.
 */

/** Body for {@link completeOnboarding}. */
export interface CompleteOnboardingPayload {
  profile: OnboardingProfile;
  /** When true the API seeds a tailored, plan-capped sample workspace. */
  seedSamples: boolean;
}

/** Current onboarding state for the active org. */
export function getOnboardingState(): Promise<OnboardingState> {
  return apiGet<OnboardingState>('/onboarding/state');
}

/**
 * Which optional features the active org has actually used. Drives the
 * contextual tips, which only render while the tool they teach is unused.
 */
export function getFeatureUsage(): Promise<FeatureUsage> {
  return apiGet<FeatureUsage>('/onboarding/feature-usage');
}

/**
 * Persist the questionnaire answers and (optionally) seed the sample
 * workspace. Returns the updated state plus a summary of what was seeded
 * (or `null` when `seedSamples` was false).
 */
export function completeOnboarding(
  payload: CompleteOnboardingPayload,
): Promise<CompleteOnboardingResult> {
  return apiPost<CompleteOnboardingResult>('/onboarding/complete', payload);
}

/** Mark onboarding completed without answering / seeding ("Skip for now"). */
export function skipOnboarding(): Promise<OnboardingState> {
  return apiPost<OnboardingState>('/onboarding/skip', {});
}

/** Remove every `isSample` record across the org (the "Clear samples" action). */
export function clearSamples(): Promise<ClearSamplesResult> {
  return apiPost<ClearSamplesResult>('/onboarding/clear-samples', {});
}

/**
 * Seed (or idempotently re-create) the universal all-widgets sample showcase —
 * one `isSample` design per widget kind, all looped on one unbound sample
 * playlist. OWNER-only server-side. A second call replaces the prior showcase.
 */
export function seedWidgetShowcase(): Promise<WidgetShowcaseResult> {
  return apiPost<WidgetShowcaseResult>('/onboarding/widget-showcase', {});
}

/** Body for {@link clearWorkspace} — re-auth for the irreversible content reset. */
export interface ClearWorkspacePayload {
  /** Account password, re-entered to confirm. */
  password: string;
  /** The workspace name, retyped exactly (case-insensitive) as a final gate. */
  confirmName: string;
  /** Authenticator/recovery code — required when the account has 2FA enabled. */
  totpCode?: string;
}

/**
 * Irreversibly delete ALL workspace content and re-arm onboarding (the
 * OWNER-only "Clear workspace" reset). Re-authenticates with the password and a
 * retyped workspace name; the returned state has `completed: false` so the
 * welcome dialog re-fires. Keeps the account, members, plan and integrations.
 */
export function clearWorkspace(
  payload: ClearWorkspacePayload,
): Promise<ClearWorkspaceResult> {
  return apiPost<ClearWorkspaceResult>('/onboarding/clear-workspace', payload);
}
