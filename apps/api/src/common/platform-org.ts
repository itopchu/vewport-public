/**
 * The reserved PLATFORM organization (ADR 186).
 *
 * A member-less, non-customer org row created by migration `1724700000000` that
 * OWNS platform-scoped content — today, the global-font copies a SUPER_ADMIN
 * promotes (`AdminFontsService`). Owning the bytes here is what makes a global
 * font survive the deletion of the org it was promoted from: both
 * `media_assets.organization_id` and `media_contents.organization_id` are
 * ON DELETE CASCADE, so content parked in a customer org dies with that customer.
 *
 * The id is COMPILED IN rather than looked up: the migration guarantees the row
 * exists (and a partial unique index on `is_platform` guarantees it is the only
 * one), so every write path can address it without a query. It MUST stay in
 * lockstep with the literal in that migration.
 *
 * No request is ever org-scoped to this id — it has no memberships, so no user
 * token can resolve to it and no tenant-guarded route can reach it. It is
 * excluded from the admin org picker and the growth activation denominator; the
 * billing / dunning / retention / quota sweeps skip it on their own because each
 * filters on a stamped timestamp column that is NULL here.
 */
export const PLATFORM_ORG_ID = '9f9f0000-0000-4000-8000-000000000001';

/** True when `orgId` is the reserved platform org (never a customer org). */
export function isPlatformOrg(orgId: string): boolean {
  return orgId === PLATFORM_ORG_ID;
}
