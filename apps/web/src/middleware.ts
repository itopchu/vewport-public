import { NextResponse, type NextRequest } from 'next/server';
import { isAdminHostHeader } from './lib/admin-host';

const STATIC_PREFIXES = ['/_next', '/favicon', '/robots', '/sitemap', '/images', '/assets'];

/**
 * True when the request targets the platform-admin host (`admin.vewport.com`,
 * `admin.localhost`, …).
 *
 * Judged on the `Host` header ALONE — see `lib/admin-host.ts` for why the
 * `x-forwarded-host` fallback that used to sit here was a full bypass of this
 * middleware's block.
 */
function isAdminHost(req: NextRequest): boolean {
  return isAdminHostHeader(req.headers.get('host'));
}

/**
 * Host-aware routing for the SINGLE Next.js app that serves both the tenant
 * dashboard (`app.vewport.com`, apex, …) and the platform-admin console
 * (`admin.vewport.com`). The admin console is a staff-only surface gated by
 * Cloudflare Zero Trust at the EDGE on `admin.vewport.com`; it must therefore be
 * reachable ONLY through that host. This middleware is the origin-side half of
 * that invariant:
 *   - On the admin host: serve ONLY `/admin` (+ its own login / setup-2fa);
 *     anything else redirects to `/admin` so the tenant dashboard never appears
 *     there and a tenant session can't be established on the admin origin.
 *   - On every OTHER host: `/admin*` is BLOCKED with a 404, so the console can
 *     never be reached off the Zero-Trust edge (e.g. via `app.vewport.com/admin`).
 *
 * Confirmed safe: the Cloudflare Tunnel preserves the `Host` header (verified —
 * the origin receives `admin.vewport.com` for admin requests), so `isAdminHost`
 * correctly distinguishes the admin host and the block never affects the real
 * console.
 *
 * NOTE: this middleware is only ONE half of the control. The admin API gateway
 * route re-checks the host itself, so the confinement does not rest on
 * middleware matcher ordering or on this file continuing to run for that path.
 *
 * NOTE: this file MUST live at `src/middleware.ts` (the app uses a `src/` dir);
 * a `middleware.ts` at the package root is NOT picked up by Next.js.
 */
export function middleware(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;

  const isStatic = STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  if (isStatic) return NextResponse.next();

  const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');

  if (isAdminHost(request)) {
    // Admin host: serve ONLY the /admin console; everything else -> /admin.
    if (isAdminPath) return NextResponse.next();
    const url = request.nextUrl.clone();
    url.pathname = '/admin';
    url.search = '';
    return NextResponse.redirect(url);
  }

  // NON-admin host (app.vewport.com, …): the platform-admin console is a
  // staff-only surface gated by Cloudflare Zero Trust at the edge on
  // admin.vewport.com. Serving it here would bypass that gate, so /admin* simply
  // does not exist on any other host.
  if (isAdminPath) {
    return new NextResponse('Not Found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
};
