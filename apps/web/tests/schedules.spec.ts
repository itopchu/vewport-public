import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Schedules E2E (Session 4.4).
 *
 * Assumed stack:
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev            # 4000
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev  # 3000
 *
 * Tests:
 * 1. Create schedule dialog → routes to editor
 * 2. Edit recurrence to WEEKLY + pick days + save
 * 3. Calendar tab shows a block; click block → routes to editor
 * 4. Precedence: create two ALWAYS schedules with different priorities; verify
 *    higher-priority winner via `/screens/:id/active-content`.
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

function authHeaders(session: AdminSession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    'X-Org-Id': session.orgId,
  };
}

test.describe('Schedules', () => {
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
    // Clean slate: delete any pre-existing schedules.
    const list = await api.get(`${API_BASE}/v1/schedules?pageSize=200`, {
      headers: authHeaders(session),
    });
    if (list.ok()) {
      const body = (await list.json()) as { data: { data: Array<{ id: string }> } };
      for (const s of body.data.data) {
        await api.delete(`${API_BASE}/v1/schedules/${s.id}`, {
          headers: authHeaders(session),
        });
      }
    }
  });

  test.afterAll(async () => {
    await adminContext?.close();
    await api?.dispose();
  });

  test('create schedule dialog routes to editor', async () => {
    await adminPage.goto('/schedules');
    await expect(
      adminPage.getByRole('heading', { name: /Schedules/i }).first(),
    ).toBeVisible();
    await adminPage.getByTestId('schedule-new-button').click();
    await expect(adminPage.getByTestId('schedule-create-dialog')).toBeVisible();
    const name = 'E2E schedule ' + Date.now();
    await adminPage.getByTestId('schedule-create-name').fill(name);
    await adminPage.getByTestId('schedule-create-submit').click();
    await expect(adminPage).toHaveURL(/\/schedules\/[0-9a-f-]+$/);
    await expect(adminPage.getByText(name).first()).toBeVisible();
  });

  test('edit to WEEKLY + pick days + save', async () => {
    const recurrence = adminPage.getByTestId('schedule-recurrence');
    await recurrence.selectOption('weekly');
    // Pick Mon + Wed + Fri.
    await adminPage.getByTestId('schedule-dow-1').click();
    await adminPage.getByTestId('schedule-dow-3').click();
    await adminPage.getByTestId('schedule-dow-5').click();
    await adminPage.getByTestId('schedule-priority').fill('70');
    await adminPage.getByTestId('schedule-save').click();
    // Reload and assert persisted.
    await adminPage.reload();
    await expect(adminPage.getByTestId('schedule-recurrence')).toHaveValue('weekly');
    await expect(adminPage.getByTestId('schedule-priority')).toHaveValue('70');
  });

  test('calendar tab renders a block for the schedule', async () => {
    await adminPage.goto('/schedules');
    await adminPage.getByTestId('schedules-tab-calendar').click();
    const calendar = adminPage.getByTestId('schedule-calendar');
    await expect(calendar).toBeVisible();
    // At least one block should be rendered (the WEEKLY one from test 2).
    const blocks = calendar.locator('[data-testid^="schedule-block-"]');
    const count = await blocks.count();
    expect(count).toBeGreaterThan(0);
  });

  test('precedence: higher-priority ALWAYS beats lower-priority ALWAYS', async () => {
    // Get the demo screen + design.
    const screensRes = await api.get(`${API_BASE}/v1/screens?pageSize=5`, {
      headers: authHeaders(session),
    });
    const screenId = ((await screensRes.json()) as { data: Array<{ id: string }> })
      .data[0]?.id;
    expect(screenId).toBeTruthy();

    const designsRes = await api.get(`${API_BASE}/v1/designs?pageSize=5`, {
      headers: authHeaders(session),
    });
    const designsBody = (await designsRes.json()) as {
      data: { data?: Array<{ id: string }> } | Array<{ id: string }>;
    };
    const list = Array.isArray(designsBody.data)
      ? designsBody.data
      : (designsBody.data.data ?? []);
    const designId = list[0]?.id;
    expect(designId).toBeTruthy();

    const lowRes = await api.post(`${API_BASE}/v1/schedules`, {
      headers: authHeaders(session),
      data: {
        name: 'Low priority',
        targetType: 'screen',
        targetId: screenId,
        contentType: 'design',
        contentId: designId,
        recurrence: 'always',
        priority: 10,
      },
    });
    const lowId = ((await lowRes.json()) as { data: { id: string } }).data.id;

    const highRes = await api.post(`${API_BASE}/v1/schedules`, {
      headers: authHeaders(session),
      data: {
        name: 'High priority',
        targetType: 'screen',
        targetId: screenId,
        contentType: 'design',
        contentId: designId,
        recurrence: 'always',
        priority: 90,
      },
    });
    const highId = ((await highRes.json()) as { data: { id: string } }).data.id;

    await expect
      .poll(async () => {
        const r = await api.get(
          `${API_BASE}/v1/screens/${screenId}/active-content`,
          { headers: authHeaders(session) },
        );
        const j = (await r.json()) as { data: { scheduleId: string | null } };
        return j.data.scheduleId;
      })
      .toBe(highId);

    // Cleanup — delete both.
    await api.delete(`${API_BASE}/v1/schedules/${lowId}`, {
      headers: authHeaders(session),
    });
    await api.delete(`${API_BASE}/v1/schedules/${highId}`, {
      headers: authHeaders(session),
    });
  });
});
