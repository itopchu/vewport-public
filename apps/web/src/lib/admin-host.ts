/**
 * Host-confinement for the platform-admin console.
 *
 * The admin console is a staff-only surface gated by Cloudflare Zero Trust at
 * the EDGE, on `admin.vewport.com` only. Every origin-side check that decides
 * "is this the admin host?" must agree, so the decision lives here and is
 * imported by both halves of the control — the routing middleware and the
 * admin API gateway route handler.
 *
 * SECURITY (2026-07-19): this deliberately reads ONLY the `Host` header.
 *
 * It previously also accepted `x-forwarded-host`, which is an ordinary
 * client-supplied header on an inbound request — nothing strips or overwrites
 * it. That made the whole confinement opt-in for the attacker: a request to
 * `POST https://app.vewport.com/admin/gw/admin/auth/login` carrying
 * `X-Forwarded-Host: admin.vewport.com` was treated as an admin-host request,
 * skipped the `/admin*` → 404 rule, reached the gateway, and the gateway then
 * injected the server-only `X-Admin-Proxy-Secret` on the attacker's behalf —
 * so `AdminProxyGuard` passed and the entire admin API was reachable from the
 * public host, off the Zero-Trust edge.
 *
 * Dropping the fallback costs nothing: the Cloudflare Tunnel preserves `Host`
 * (verified — the origin receives `admin.vewport.com` for admin requests), so
 * the header this reads is the one that actually arrives. If a future ingress
 * ever rewrites `Host`, the fix is to make that proxy pass the original host in
 * a header IT controls and strips from client input — never to re-trust a raw
 * forwarded header here.
 */

/** The DNS label that identifies the admin host (`admin.vewport.com` → `admin`). */
const ADMIN_LABEL = 'admin';

/**
 * Left-most DNS label of a host header value (handles a `:port` and the
 * `host.domain.tld` shape). Returns the label or null — e.g.
 * `admin.vewport.com` → `admin`, `app.vewport.com` → `app`.
 *
 * A comma-joined value is rejected outright rather than split: a legitimate
 * `Host` header never contains a comma, so its presence means someone is
 * trying to smuggle a second value past the check.
 */
function leftLabel(headerValue: string | null): string | null {
  if (!headerValue || headerValue.includes(',')) return null;
  const trimmed = headerValue.trim();
  return trimmed.split(':')[0]?.split('.')[0]?.toLowerCase() ?? null;
}

/**
 * True when this request genuinely targets the platform-admin host, judged
 * solely by the `Host` header. Accepts the header value directly so both
 * `NextRequest` and a plain `Headers` caller can use it.
 */
export function isAdminHostHeader(hostHeader: string | null): boolean {
  return leftLabel(hostHeader) === ADMIN_LABEL;
}
