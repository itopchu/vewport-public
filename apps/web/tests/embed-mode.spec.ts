import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Embed mode E2E (Session 6.1 Track B).
 *
 * Verifies that appending `?embed=1` to a dashboard designer URL:
 *   - renders the designer chrome (viewport + canvas)
 *   - hides the Sidebar and Topbar so the designer can be iframed
 *     inside the player portal or a partner's CMS.
 *
 * The inverse test (no `?embed`) confirms the dashboard shell still
 * renders Sidebar + Topbar so the flag is strictly opt-in.
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev                         # port 4400 (docker-dev)
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev       # port 4401 (docker-dev)
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';

const DEMO_DESIGN_ID = '00000000-0000-4000-8000-000000000000';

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

test.describe('Designer embed mode (?embed=1)', () => {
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

  test('designer with ?embed=1 hides sidebar and topbar', async () => {
    await adminPage.goto(`/designs/${DEMO_DESIGN_ID}?embed=1`);
    await expect(adminPage.getByTestId('designer-viewport')).toBeVisible({
      timeout: 15_000,
    });
    await expect(adminPage.getByTestId('designer-canvas')).toBeVisible();
    await expect(adminPage.getByTestId('embed-shell')).toBeVisible();

    // Chrome elements must not render in embed mode.
    await expect(adminPage.getByTestId('sidebar')).toHaveCount(0);
    await expect(adminPage.getByTestId('topbar')).toHaveCount(0);
  });

  test('designer without ?embed=1 shows sidebar and topbar', async () => {
    await adminPage.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect(adminPage.getByTestId('designer-viewport')).toBeVisible({
      timeout: 15_000,
    });
    await expect(adminPage.getByTestId('sidebar')).toBeVisible();
    await expect(adminPage.getByTestId('topbar')).toBeVisible();
    await expect(adminPage.getByTestId('embed-shell')).toHaveCount(0);
  });
});
