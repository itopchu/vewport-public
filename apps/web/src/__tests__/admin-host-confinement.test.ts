import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from '../middleware';
import { isAdminHostHeader } from '../lib/admin-host';

/**
 * H3 regression (2026-07-19) — the admin API was reachable on the public host
 * via one header.
 *
 * `isAdminHost()` trusted `x-forwarded-host` as if a proxy had set it, but on an
 * inbound request it is an ordinary client header that nothing strips. So
 * `POST https://app.vewport.com/admin/gw/admin/auth/login` carrying
 * `X-Forwarded-Host: admin.vewport.com` was treated as an admin-host request:
 * it skipped the `/admin*` → 404 rule, reached the gateway route, and the
 * gateway injected the server-only `X-Admin-Proxy-Secret` on the attacker's
 * behalf — so `AdminProxyGuard` passed and the whole admin API was exposed off
 * the Cloudflare Zero Trust edge that only fronts `admin.vewport.com`.
 *
 * Both halves of the control are covered: the middleware block, and the
 * gateway route's own host check (which must hold even if the middleware never
 * runs for that path).
 */

const ADMIN_PATH = '/admin/gw/admin/auth/login';

function request(
  path: string,
  headers: Record<string, string>,
  method = 'GET',
): NextRequest {
  const host = headers.host ?? 'app.vewport.com';
  return new NextRequest('https://' + host + path, { method, headers });
}

describe('middleware — admin host confinement', () => {
  it('404s /admin* on the public host even when X-Forwarded-Host claims the admin host', () => {
    const response = middleware(
      request(ADMIN_PATH, {
        host: 'app.vewport.com',
        'x-forwarded-host': 'admin.vewport.com',
      }),
    );

    // THE bypass, expressed exactly. Against the unfixed middleware this is a
    // NextResponse.next() and the request proceeds to the gateway route.
    expect(response.status).toBe(404);
  });

  it.each([
    'admin.vewport.com',
    'admin.vewport.com:443',
    'app.vewport.com, admin.vewport.com',
    'ADMIN.vewport.com',
  ])('ignores a forged X-Forwarded-Host of %s', (forgery) => {
    const response = middleware(
      request(ADMIN_PATH, { host: 'app.vewport.com', 'x-forwarded-host': forgery }),
    );
    expect(response.status).toBe(404);
  });

  it('still serves /admin on the genuine admin host', () => {
    const response = middleware(
      request('/admin', { host: 'admin.vewport.com' }),
    );
    // NextResponse.next() — not a 404, not a redirect.
    expect(response.status).toBe(200);
  });

  it('redirects non-admin paths on the admin host back to /admin', () => {
    const response = middleware(request('/media', { host: 'admin.vewport.com' }));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/admin');
  });

  it('leaves ordinary dashboard traffic on the public host alone', () => {
    const response = middleware(request('/media', { host: 'app.vewport.com' }));
    expect(response.status).toBe(200);
  });
});

describe('isAdminHostHeader — only the Host header decides', () => {
  it.each([
    ['admin.vewport.com', true],
    ['admin.localhost', true],
    ['admin.vewport.com:3000', true],
    ['ADMIN.VEWPORT.COM', true],
    ['app.vewport.com', false],
    ['vewport.com', false],
    ['administrator.vewport.com', false],
    ['adminx.vewport.com', false],
    [null, false],
    ['', false],
    // A comma can only be a smuggling attempt — a real Host header has none.
    ['app.vewport.com, admin.vewport.com', false],
    ['admin.vewport.com, app.vewport.com', false],
  ])('%s → %s', (host, expected) => {
    expect(isAdminHostHeader(host)).toBe(expected);
  });
});

describe('admin gateway route — independent host gate', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  /**
   * Drives the real route handler. `fetch` is stubbed so that ANY forwarding
   * attempt is observable — the assertion is not merely "404" but "the upstream
   * admin API was never contacted", which is what actually matters: reaching
   * `fetch` means the proxy secret was already attached.
   */
  async function callGateway(headers: Record<string, string>): Promise<{
    status: number;
    upstreamCalls: number;
  }> {
    const fetchSpy = vi.fn(
      async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const { POST } = await import('../app/(admin)/admin/gw/[...path]/route');
    const response = await POST(
      request(ADMIN_PATH, headers, 'POST'),
      { params: Promise.resolve({ path: ['admin', 'auth', 'login'] }) },
    );
    return { status: response.status, upstreamCalls: fetchSpy.mock.calls.length };
  }

  it('404s and never forwards when X-Forwarded-Host forges the admin host', async () => {
    const result = await callGateway({
      host: 'app.vewport.com',
      'x-forwarded-host': 'admin.vewport.com',
      'content-type': 'application/json',
    });

    expect(result.status).toBe(404);
    // The load-bearing assertion: no upstream call means the server-only
    // X-Admin-Proxy-Secret was never attached to an attacker's request.
    expect(result.upstreamCalls).toBe(0);
  });

  it('404s and never forwards on the public host with no forgery at all', async () => {
    const result = await callGateway({
      host: 'app.vewport.com',
      'content-type': 'application/json',
    });
    expect(result.status).toBe(404);
    expect(result.upstreamCalls).toBe(0);
  });

  it('forwards normally on the genuine admin host', async () => {
    const result = await callGateway({
      host: 'admin.vewport.com',
      'content-type': 'application/json',
    });

    // The gate must not break the real console — a fix that 404s everything
    // would pass both tests above and still be wrong.
    expect(result.status).toBe(200);
    expect(result.upstreamCalls).toBe(1);
  });
});
