import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Templates E2E (Phase 5 �?" Session 5.0).
 *
 * Assumed stack (operator launches manually):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api seed:templates
 *   - pnpm --filter @vewport/api dev                        # 4000
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev      # 3000
 *
 * Tests:
 *  1. Browse templates and filter by category RETAIL.
 *  2. Create a design from the "Weekly Sale" template and verify the
 *     router lands on /designs/:id.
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

test.describe('Templates', () => {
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

  test('browse templates and filter by RETAIL category', async () => {
    await adminPage.goto('/templates');
    await expect(
      adminPage.getByRole('heading', { name: /Templates/i }).first(),
    ).toBeVisible();

    // Wait for the initial load to settle.
    await expect(adminPage.getByTestId('template-list')).toBeVisible({
      timeout: 10_000,
    });

    // Filter down to RETAIL.
    await adminPage.getByTestId('template-category-filter').selectOption('RETAIL');

    // "Weekly Sale" card should appear after filtering.
    await expect(
      adminPage.locator('[data-testid="template-card"][data-template-name="Weekly Sale"]'),
    ).toBeVisible({ timeout: 10_000 });

    // Every visible card's data-template-name should be one of the three
    // seeded RETAIL templates.
    const visibleNames = await adminPage
      .locator('[data-testid="template-card"]')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute('data-template-name')),
      );
    const allowed = new Set(['Weekly Sale', 'New Arrivals', 'Store Hours']);
    for (const n of visibleNames) {
      expect(
        n && allowed.has(n),
        'card "' + String(n) + '" is not a RETAIL seed name',
      ).toBeTruthy();
    }
  });

  test('create a design from the Weekly Sale template', async () => {
    // Fresh navigation so the store resets.
    await adminPage.goto('/templates');
    await expect(adminPage.getByTestId('template-list')).toBeVisible({
      timeout: 10_000,
    });
    await adminPage
      .getByTestId('template-category-filter')
      .selectOption('RETAIL');

    const card = adminPage.locator(
      '[data-testid="template-card"][data-template-name="Weekly Sale"]',
    );
    await expect(card).toBeVisible({ timeout: 10_000 });

    await card.getByTestId('template-use-button').click();

    const dialog = adminPage.getByTestId('template-use-dialog');
    await expect(dialog).toBeVisible();

    const designName = 'E2E from Weekly Sale ' + Date.now();
    const nameInput = dialog.getByTestId('template-use-name');
    await nameInput.fill(designName);
    await dialog.getByTestId('template-use-submit').click();

    // Expect redirect to the newly created design.
    await expect(adminPage).toHaveURL(/\/designs\/[0-9a-f-]+$/, {
      timeout: 15_000,
    });

    // And the design itself should load (heading shows the name we picked).
    await expect(adminPage.getByText(designName).first()).toBeVisible({
      timeout: 10_000,
    });
  });
});
