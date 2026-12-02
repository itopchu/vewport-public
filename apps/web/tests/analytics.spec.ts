import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Analytics E2E — Phase 5 Track B.
 *
 * Assumed stack (operator launches manually):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev             # 4000
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev   # 3000
 *
 * Tests:
 *   1. /analytics renders the 4-stat-card dashboard.
 *   2. /analytics/proof-of-play triggers a CSV download on Export click.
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

async function seedWebAuth(
  context: BrowserContext,
  session: AdminSession,
): Promise<void> {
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

test.describe('Analytics', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let adminContext: BrowserContext;
  let adminPage: Page;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    adminContext = await browser.newContext({
      baseURL: WEB_BASE,
      acceptDownloads: true,
    });
    await seedWebAuth(adminContext, session);
    adminPage = await adminContext.newPage();
  });

  test.afterAll(async () => {
    await adminContext?.close();
    await api?.dispose();
  });

  test('analytics dashboard renders stats', async () => {
    await adminPage.goto('/analytics');
    await expect(
      adminPage.getByRole('heading', { name: /Analytics/i }).first(),
    ).toBeVisible();

    // The 4-card stat grid is behind `analytics-stat-cards`.
    const grid = adminPage.getByTestId('analytics-stat-cards');
    await expect(grid).toBeVisible({ timeout: 10_000 });

    // All four metric labels present.
    for (const label of ['Total screens', 'Online now', 'Plays today', 'Avg uptime 7d']) {
      await expect(grid.getByText(label, { exact: false }).first()).toBeVisible();
    }

    // Each card has a numeric value (or the em-dash placeholder). Matching
    // either satisfies "card rendered with a value slot".
    const statValues = grid.locator('.text-3xl');
    await expect(statValues).toHaveCount(4);
  });

  test('proof-of-play CSV export', async () => {
    await adminPage.goto('/analytics/proof-of-play');
    await expect(
      adminPage.getByRole('heading', { name: /Proof of play/i }).first(),
    ).toBeVisible();

    const exportBtn = adminPage.getByTestId('export-csv-button');
    await expect(exportBtn).toBeVisible();

    // The CSV exporter streams via fetch + Blob, so the browser surfaces a
    // download event. Set up the waiter *before* the click.
    const downloadPromise = adminPage.waitForEvent('download', { timeout: 15_000 });
    await exportBtn.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/proof-of-play/);
  });
});
