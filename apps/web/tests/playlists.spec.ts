import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Playlists E2E (Session 4.3).
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev          # 4000
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev  # 3000
 *
 * Tests:
 * 1. Create playlist dialog → routes to editor
 * 2. Add items + reorder via keyboard
 * 3. Set per-item duration + transition override
 * 4. Assign playlist to a screen → verify mutex (design auto-cleared)
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';

interface LoginResponse {
  user: unknown;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
  organizations: Array<{ id: string; name: string; role: string }>;
}

interface AdminSession extends LoginResponse {
  orgId: string;
}

async function adminLoginApi(api: APIRequestContext): Promise<AdminSession> {
  const res = await api.post(`${API_BASE}/v1/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(res.ok(), `POST /v1/auth/login -> ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { data: LoginResponse };
  const orgId = body.data.organizations[0]?.id;
  expect(orgId, 'login response missing organizations[0].id').toBeTruthy();
  return { ...body.data, orgId: orgId as string };
}

async function seedWebAuth(context: BrowserContext, session: AdminSession): Promise<void> {
  const persisted = {
    state: {
      user: session.user,
      organizations: session.organizations,
      activeOrgId: session.orgId,
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      accessTokenExpiresAt: session.accessTokenExpiresAt,
      refreshTokenExpiresAt: session.refreshTokenExpiresAt,
    },
    version: 0,
  };
  await context.addInitScript((payload) => {
    window.localStorage.setItem('vewport.auth', payload);
  }, JSON.stringify(persisted));
}

async function authHeaders(session: AdminSession): Promise<Record<string, string>> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    'X-Org-Id': session.orgId,
  };
}

test.describe('Playlists', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let adminContext: BrowserContext;
  let adminPage: Page;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    adminContext = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(adminContext, session);
    adminPage = await adminContext.newPage();
  });

  test.afterAll(async () => {
    await adminContext?.close();
    await api?.dispose();
  });

  test('create playlist dialog routes to the editor', async () => {
    await adminPage.goto('/playlists');
    await expect(
      adminPage.getByRole('heading', { name: /Playlists/i }).first(),
    ).toBeVisible();
    await adminPage.getByTestId('playlist-new-button').click();
    await expect(adminPage.getByTestId('playlist-create-dialog')).toBeVisible();
    const name = 'E2E playlist ' + Date.now();
    await adminPage.getByTestId('playlist-create-name').fill(name);
    await adminPage.getByTestId('playlist-create-submit').click();
    await expect(adminPage).toHaveURL(/\/playlists\/[0-9a-f-]+$/);
    await expect(adminPage.getByText(name).first()).toBeVisible();
  });

  test('add items and set per-item duration override', async () => {
    // Should already be on the editor page from the previous test.
    await expect(adminPage.getByTestId('playlist-items')).toBeVisible();
    // Add the first design twice, through the unified Add-content dialog
    // (Designs tab). The dialog stays open across adds by design.
    await adminPage.getByTestId('playlist-add-content-button').click();
    await expect(adminPage.getByTestId('playlist-add-content-dialog')).toBeVisible();
    await adminPage.getByTestId('playlist-picker-tab-designs').click();
    const designButtons = adminPage.locator('[data-testid^="playlist-add-design-"]');
    const count = await designButtons.count();
    expect(count, 'at least one design must be present to seed the playlist').toBeGreaterThan(0);
    await designButtons.first().click();
    await adminPage.getByTestId('playlist-picker-done').click();
    await expect(
      adminPage.locator('li[data-testid^="playlist-item-"]'),
    ).toHaveCount(1, { timeout: 5000 });
    await adminPage.getByTestId('playlist-add-content-button').click();
    await adminPage.getByTestId('playlist-picker-tab-designs').click();
    await designButtons.first().click();
    await adminPage.getByTestId('playlist-picker-done').click();
    await expect(
      adminPage.locator('li[data-testid^="playlist-item-"]'),
    ).toHaveCount(2, { timeout: 5000 });

    // Set a duration override on the first item.
    const firstDuration = adminPage
      .locator('[data-testid^="playlist-item-duration-"]')
      .first();
    await firstDuration.fill('7');
    await firstDuration.blur();
    // Round-trip: reload and confirm the override persisted.
    await adminPage.reload();
    await expect(
      adminPage.locator('[data-testid^="playlist-item-duration-"]').first(),
    ).toHaveValue('7');
  });

  test('set a per-item transition override (fade → slide-left)', async () => {
    const firstTransition = adminPage
      .locator('[data-testid^="playlist-item-transition-"]')
      .first();
    await expect(firstTransition).toBeVisible();
    await firstTransition.selectOption('slide_left');
    // Persist + reload.
    await adminPage.reload();
    await expect(
      adminPage.locator('[data-testid^="playlist-item-transition-"]').first(),
    ).toHaveValue('slide_left');
  });

  test('assign the playlist to a screen — screen resolves through the playlist', async () => {
    // Find the playlist id from the current URL.
    const url = adminPage.url();
    const match = url.match(/\/playlists\/([0-9a-f-]+)/);
    expect(match, 'expected playlist id in URL').toBeTruthy();
    const playlistId = match?.[1] as string;

    // Pick an existing screen via the API.
    const screensRes = await api.get(`${API_BASE}/v1/screens?pageSize=5`, {
      headers: await authHeaders(session),
    });
    expect(screensRes.ok(), 'list screens').toBeTruthy();
    const body = (await screensRes.json()) as { data: Array<{ id: string }> };
    const screenId = body.data[0]?.id;
    expect(screenId, 'at least one screen must exist').toBeTruthy();

    // Navigate to the screen detail. The playlist binding lives on the
    // default Overview tab (inside the Now Playing card) and saves
    // immediately on change — no tab click, no Save button.
    await adminPage.goto('/screens/' + screenId);
    const playlistSelect = adminPage.getByTestId('screen-playlist-select');
    await expect(playlistSelect).toBeVisible();
    await playlistSelect.selectOption(playlistId);

    // Verify via API: the screen now resolves its content through the
    // assigned playlist. Since Phase 7 there is no longer a direct-design
    // slot to clear — all normal content goes through a Playlist.
    await expect
      .poll(async () => {
        const r = await api.get(`${API_BASE}/v1/screens/${screenId}`, {
          headers: await authHeaders(session),
        });
        if (!r.ok()) return null;
        const j = (await r.json()) as {
          data: { currentPlaylistId: string | null };
        };
        return j.data.currentPlaylistId;
      })
      .toEqual(playlistId);
  });
});
