import { type NextRequest, NextResponse } from 'next/server';
import { isAdminHostHeader } from '@/lib/admin-host';

/**
 * Admin-API REVERSE PROXY (the gateway). The admin console (admin.vewport.com,
 * behind Cloudflare Zero Trust) calls this SAME-ORIGIN path instead of the
 * public api host; this server-side handler forwards the request to the
 * INTERNAL api over the Docker network and injects the server-only
 * `X-Admin-Proxy-Secret`. The api's `AdminProxyGuard` 404s any `/v1/admin/*`
 * request lacking that secret — so the admin API (incl. admin login) does NOT
 * exist on `api.vewport.com`; it is reachable only through this gateway, which
 * the host-routing middleware in turn confines to the admin host (`/admin/*` is
 * 404 on every other host). `app.vewport.com` therefore has no path to it.
 *
 * Mapping: `/admin/gw/<p>` → `${ADMIN_API_INTERNAL_URL}/<p>`, e.g.
 * `/admin/gw/admin/orgs` → `http://api:4000/v1/admin/orgs`.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const INTERNAL_API = (
  process.env.ADMIN_API_INTERNAL_URL ?? 'http://api:4000/v1'
).replace(/\/$/, '');
const PROXY_SECRET = process.env.ADMIN_PROXY_SECRET ?? '';

// Never forwarded onward. `x-admin-proxy-secret` is stripped from the INCOMING
// request so a client can't inject/override it — only this gateway sets it.
const STRIP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'x-admin-proxy-secret',
  'x-forwarded-host',
  'x-forwarded-for',
  'cf-connecting-ip',
]);
const STRIP_RESPONSE_HEADERS = new Set([
  'transfer-encoding',
  'connection',
  'content-encoding',
  'content-length',
]);

/**
 * Byte-identical to what the routing middleware returns for `/admin*` off the
 * admin host, so this gate leaks nothing about whether the route exists.
 */
function notFound(): NextResponse {
  return new NextResponse('Not Found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

async function proxy(
  request: NextRequest,
  path: string[] | undefined,
): Promise<Response> {
  // SECURITY: the gateway re-checks the host ITSELF rather than trusting that
  // the middleware already blocked this path. Two reasons it must not delegate:
  // this handler is what injects `X-Admin-Proxy-Secret` — the credential that
  // makes `AdminProxyGuard` open — so it is the last place that can refuse
  // before an attacker's request is signed with it; and a matcher change,
  // route-group move, or middleware short-circuit would otherwise silently
  // un-gate the entire admin API. Defence in depth for a Zero-Trust boundary
  // is not optional. See lib/admin-host.ts for why only `Host` is consulted.
  if (!isAdminHostHeader(request.headers.get('host'))) {
    return notFound();
  }

  const suffix = (path ?? []).map((s) => encodeURIComponent(s)).join('/');
  const target = `${INTERNAL_API}/${suffix}${request.nextUrl.search}`;

  const headers = new Headers();
  request.headers.forEach((value, key) => {
    if (!STRIP_REQUEST_HEADERS.has(key.toLowerCase())) headers.set(key, value);
  });
  // The trust anchor: only this server-side gateway holds the secret.
  if (PROXY_SECRET) headers.set('x-admin-proxy-secret', PROXY_SECRET);

  const method = request.method.toUpperCase();
  const body =
    method === 'GET' || method === 'HEAD'
      ? undefined
      : await request.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers,
      body,
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'ADMIN_GATEWAY_UNREACHABLE',
          message: 'The admin API gateway is temporarily unavailable.',
        },
      },
      { status: 502 },
    );
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!STRIP_RESPONSE_HEADERS.has(key.toLowerCase())) {
      responseHeaders.set(key, value);
    }
  });
  return new NextResponse(await upstream.arrayBuffer(), {
    status: upstream.status,
    headers: responseHeaders,
  });
}

type Ctx = { params: Promise<{ path?: string[] }> };

export async function GET(request: NextRequest, ctx: Ctx): Promise<Response> {
  return proxy(request, (await ctx.params).path);
}
export async function POST(request: NextRequest, ctx: Ctx): Promise<Response> {
  return proxy(request, (await ctx.params).path);
}
export async function PUT(request: NextRequest, ctx: Ctx): Promise<Response> {
  return proxy(request, (await ctx.params).path);
}
export async function PATCH(request: NextRequest, ctx: Ctx): Promise<Response> {
  return proxy(request, (await ctx.params).path);
}
export async function DELETE(request: NextRequest, ctx: Ctx): Promise<Response> {
  return proxy(request, (await ctx.params).path);
}
