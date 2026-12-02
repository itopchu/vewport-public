/**
 * Sites (a.k.a. locations / venues) — a first-class subdivision of an
 * organization. An org has many sites; every site-scoped resource (screens,
 * kiosk apps / menus / orders, and — in later phases — signage content) belongs
 * to exactly one site. A client running several physical stores models each as
 * a site and switches between them with the dashboard Site switcher.
 *
 * Every org has exactly one auto-created **default** site ({@link Site.isDefault}).
 * Single-site clients never interact with the concept beyond seeing its name in
 * the switcher; the default site is created with the org and can't be deleted.
 */
export interface SiteMetadata {
  /** Free-form physical-address line shown on the site card, or absent. */
  address?: string;
  city?: string;
  country?: string;
  [key: string]: unknown;
}

export interface Site {
  id: string;
  organizationId: string;
  name: string;
  /** URL-safe handle, unique within the organization. */
  slug: string;
  /**
   * IANA timezone of the physical site (e.g. `Europe/Amsterdam`), or null when
   * unset. Sites are physical places, so this is the natural home for the
   * timezone schedules resolve against in later phases.
   */
  timezone: string | null;
  metadata: SiteMetadata;
  /**
   * The org's primary site — auto-created with the organization. Exactly one
   * site per org is the default; it cannot be deleted while it holds that role.
   */
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSitePayload {
  name: string;
  timezone?: string | null;
  metadata?: SiteMetadata;
}

export interface UpdateSitePayload {
  name?: string;
  timezone?: string | null;
  metadata?: SiteMetadata;
}

/**
 * HTTP header carrying the active Site id on every site-scoped API call —
 * mirrors `X-Org-Id`. Validated server-side by `SiteGuard` to belong to the
 * request's organization; an absent header resolves to the org's default site.
 * Lowercase because Node lowercases incoming header names.
 */
export const SITE_HEADER = 'x-site-id';
