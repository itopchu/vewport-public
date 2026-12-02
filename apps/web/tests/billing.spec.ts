import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Track C billing E2E. Two tests:
 *   1) The /billing page renders all four plan cards plus the current plan.
 *   2) A 403 PLAN_LIMIT_EXCEEDED surfaces the UpgradePrompt modal.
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

test.describe('Billing page', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let ctx: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    ctx = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(ctx, session);
    page = await ctx.newPage();
  });

  test.afterAll(async () => {
    await page.close();
    await ctx.close();
    await api.dispose();
  });

  test('billing page shows plan cards and current plan', async () => {
    await page.goto('/billing');
    await expect(page.getByTestId('current-plan')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('plan-cards')).toBeVisible();
    for (const plan of ['free', 'starter', 'professional', 'enterprise'] as const) {
      await expect(page.getByTestId('plan-card-' + plan)).toBeVisible();
    }
  });

  test('upgrade prompt shows on PLAN_LIMIT_EXCEEDED 403', async () => {
    // Intercept any API call from /billing, then trigger a failing one by
    // forcing a route that will now respond 403 with the plan-limit payload.
    await page.route('**/v1/billing/subscription', async (route) => {
      const body = {
        success: false,
        error: {
          code: 'PLAN_LIMIT_EXCEEDED',
          message: 'Organization plan limit reached',
          limit: 1,
          current: 1,
          plan: 'free',
          kind: 'screens',
          upgradePath: '/billing?suggested=starter',
        },
      };
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    });

    await page.goto('/billing');
    await expect(page.getByTestId('upgrade-prompt')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('upgrade-prompt-cta')).toBeVisible();
  });
});
