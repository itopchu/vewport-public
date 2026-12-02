import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: { apiBaseUrl: 'https://api.invalid/v1' } }));
const fixture = vi.hoisted(() => ({
  state: {
    user: { id: 'owner-a' }, activeOrgId: 'workspace-a', activeSiteId: null,
    accessToken: 'synthetic-a', refreshToken: 'synthetic-refresh-a', accessTokenExpiresAt: null as string | null,
    clear: vi.fn(), setSession: vi.fn(),
  },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: { getState: () => fixture.state } }));

import { apiPost, refreshAccessToken, setPlanLimitListener } from '../api-client';

const expectedAuthContext = { userId: 'owner-a', organizationId: 'workspace-a' };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
beforeEach(() => {
  fixture.state.user = { id: 'owner-a' };
  fixture.state.activeOrgId = 'workspace-a';
  fixture.state.accessToken = 'synthetic-a';
  fixture.state.refreshToken = 'synthetic-refresh-a';
  fixture.state.accessTokenExpiresAt = null;
  fixture.state.clear.mockReset(); fixture.state.setSession.mockReset();
});
afterEach(() => { vi.unstubAllGlobals(); setPlanLimitListener(null); });

describe('context-bound API continuation', () => {
  it('checks context after delayed JSON before running a workspace billing listener', async () => {
    const listener = vi.fn(); setPlanLimitListener(listener);
    const response = json({}, 403);
    vi.spyOn(response, 'json').mockImplementation(async () => {
      fixture.state.activeOrgId = 'workspace-b';
      return { success: false, error: { code: 'PLAN_LIMIT_EXCEEDED', message: 'Limit' } };
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(apiPost('/preview-recordings', {}, { expectedAuthContext })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not redirect a replacement account when an unscoped old request awaits refresh', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/auth/refresh')) {
        fixture.state.user = { id: 'owner-b' }; fixture.state.accessToken = 'synthetic-b'; fixture.state.refreshToken = 'synthetic-refresh-b';
        return json({ success: true, data: { accessToken: 'old-account-token', user: { id: 'owner-a' } } });
      }
      return json({ success: false, error: { code: 'EXPIRED', message: 'Expired' } }, 401);
    }));
    await expect(apiPost('/ordinary-request', {})).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(fixture.state.setSession).not.toHaveBeenCalled(); expect(fixture.state.clear).not.toHaveBeenCalled();
  });

  it('a replacement account refresh does not join an obsolete account flight', async () => {
    let settleOld: ((response: Response) => void) | undefined;
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const token = JSON.parse(String(init?.body)) as { refreshToken: string };
      if (token.refreshToken === 'synthetic-refresh-a') return new Promise<Response>((resolve) => { settleOld = resolve; });
      return Promise.resolve(json({ success: true, data: { accessToken: 'synthetic-b', user: { id: 'owner-b' } } }));
    }); vi.stubGlobal('fetch', fetch);
    const old = refreshAccessToken();
    fixture.state.user = { id: 'owner-b' }; fixture.state.refreshToken = 'synthetic-refresh-b';
    try {
      await expect(refreshAccessToken()).resolves.toBe('synthetic-b');
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      settleOld?.(json({ success: true, data: { accessToken: 'synthetic-a', user: { id: 'owner-a' } } }));
      await expect(old).resolves.toBeNull();
    }
  });

  it('refuses a changed workspace before sending any request', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    fixture.state.activeOrgId = 'workspace-b';
    await expect(apiPost('/preview-recordings', { sizeBytes: 3 }, { expectedAuthContext })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not refresh or retry a401 after the workspace changed during the request', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      fixture.state.activeOrgId = 'workspace-b';
      return json({ success: false, error: { code: 'EXPIRED', message: 'Expired' } }, 401);
    }); vi.stubGlobal('fetch', fetch);
    await expect(apiPost('/preview-recordings', { sizeBytes: 3 }, { expectedAuthContext })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const init = fetch.mock.calls[0]?.[1] as RequestInit | undefined;
    // The actual request's headers belong to the starting workspace.
    expect(init?.headers).toMatchObject({ 'X-Org-Id': 'workspace-a', Authorization: 'Bearer synthetic-a' });
  });

  it('does not replay a captured body after a workspace change during401 refresh', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/auth/refresh')) {
        fixture.state.activeOrgId = 'workspace-b';
        return json({ success: true, data: { accessToken: 'synthetic-new', user: { id: 'owner-a' } } });
      }
      return json({ success: false, error: { code: 'EXPIRED', message: 'Expired' } }, 401);
    }); vi.stubGlobal('fetch', fetch);
    await expect(apiPost('/preview-recordings', { privateCapture: true }, { expectedAuthContext })).rejects.toMatchObject({ code: 'AUTH_CONTEXT_CHANGED' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map((call) => String(call[0]))).toEqual(['https://api.invalid/v1/preview-recordings', 'https://api.invalid/v1/auth/refresh']);
  });

  it.each([true, false])('a late refresh result (ok=%s) cannot overwrite or clear a replacement account', async (ok) => {
    const fetch = vi.fn(async () => {
      fixture.state.user = { id: 'owner-b' };
      fixture.state.refreshToken = 'synthetic-refresh-b';
      return ok ? json({ success: true, data: { accessToken: 'old-account-token', user: { id: 'owner-a' } } }) : json({}, 401);
    }); vi.stubGlobal('fetch', fetch);
    await expect(refreshAccessToken()).resolves.toBeNull();
    expect(fixture.state.setSession).not.toHaveBeenCalled();
    expect(fixture.state.clear).not.toHaveBeenCalled();
    expect(fixture.state.user.id).toBe('owner-b');
  });
});
