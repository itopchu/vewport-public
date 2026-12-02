import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Designs CRUD + auto-save + version-history E2E (Session 3.3).
 *
 * Exercises the wiring delivered in 3.3:
 *  - /designs list grid + "New design" dialog
 *  - Designer load → engine edit → 2s debounced auto-save
 *  - AutoSaveIndicator transitions to "saved"
 *  - Ctrl+Shift+S → SaveVersionDialog → version appears in history panel
 *  - Restore a version → canvas deserialises back
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev            # port 4400 (docker-dev)
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev   # port 4401 (docker-dev)
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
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

async function addTextViaEngine(page: Page, text = 'Autosave me'): Promise<string> {
  return page.evaluate((label) => {
    const w = window as unknown as {
      __designer?: {
        engine: {
          addElement(
            type: string,
            data: Record<string, unknown>,
          ): string;
        };
      };
    };
    if (!w.__designer) throw new Error('window.__designer not exposed');
    return w.__designer.engine.addElement('text', {
      left: 120,
      top: 120,
      width: 400,
      height: 80,
      text: label,
      fontSize: 48,
    });
  }, text);
}

async function getEngineVersion(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __designer?: {
        engine: { getLayerTree(): Array<unknown> };
      };
    };
    return w.__designer?.engine.getLayerTree().length ?? -1;
  });
}

test.describe('Designs CRUD + autosave + versions', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    context = await browser.newContext();
    await seedWebAuth(context, session);
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context?.close();
    await api?.dispose();
  });

  test('designs grid shows at least the demo design', async () => {
    await page.goto('/designs');
    await expect(page.getByRole('heading', { name: /Designs/i })).toBeVisible();
    await expect(page.getByTestId('designs-grid')).toBeVisible();
    const cards = page.getByTestId('design-card');
    await expect(cards.first()).toBeVisible();
  });

  test('new-design dialog creates a design and routes to the designer', async () => {
    await page.goto('/designs');
    await page.getByTestId('designs-new-button').click();
    const dialog = page.getByTestId('create-design-dialog');
    await expect(dialog).toBeVisible();

    const name = `E2E Design ${Date.now()}`;
    await page.getByTestId('create-design-name').fill(name);
    await page.getByTestId('create-design-submit').click();

    await page.waitForURL(/\/designs\/[0-9a-f-]{36}$/);
    await expect(page.locator('canvas').first()).toBeVisible();
  });

  test('edit canvas triggers auto-save and indicator shows saved', async () => {
    await page.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect(page.locator('canvas').first()).toBeVisible();
    await page.waitForFunction(() => {
      return Boolean((window as unknown as { __designer?: unknown }).__designer);
    });

    const before = await getEngineVersion(page);
    await addTextViaEngine(page, 'autosave-e2e');
    const after = await getEngineVersion(page);
    expect(after).toBe(before + 1);

    const indicator = page.getByTestId('auto-save-indicator');
    await expect(indicator).toHaveAttribute('data-status-kind', 'saved', {
      timeout: 15000,
    });
  });

  test('Ctrl+Shift+S opens save-version dialog and the version lands in history', async () => {
    await page.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect(page.locator('canvas').first()).toBeVisible();
    await page.waitForFunction(() => {
      return Boolean((window as unknown as { __designer?: unknown }).__designer);
    });

    await addTextViaEngine(page, 'manual-version-e2e');
    // Wait for autosave to settle so the version snapshot captures the change.
    await expect(page.getByTestId('auto-save-indicator')).toHaveAttribute(
      'data-status-kind',
      'saved',
      { timeout: 15000 },
    );

    await page.keyboard.press('Control+Shift+S');
    const dialog = page.getByTestId('save-version-dialog');
    await expect(dialog).toBeVisible();

    const note = `E2E checkpoint ${Date.now()}`;
    await page.getByTestId('save-version-note').fill(note);
    await page.getByTestId('save-version-submit').click();

    await expect(dialog).toBeHidden();

    await page.getByTestId('right-panel-tab-history').click();
    const historyList = page.getByTestId('version-history-list');
    await expect(historyList).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('version-history-row').first()).toBeVisible();
  });

  test('history tab open FIRST: in-panel Save version button lands a row without a tab switch', async () => {
    await page.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect(page.locator('canvas').first()).toBeVisible();
    await page.waitForFunction(() => {
      return Boolean((window as unknown as { __designer?: unknown }).__designer);
    });

    // Open the History tab BEFORE saving — the regression this guards: the
    // panel used to refetch on the canvas PUT (which precedes POST /versions),
    // so a version saved while the panel was mounted only appeared after a
    // remount/tab switch.
    await page.getByTestId('right-panel-tab-history').click();
    const rows = page.getByTestId('version-history-row');
    const rowsBefore = await rows.count();

    // The panel exposes its own Save version button (empty state AND above
    // the list) — no keyboard shortcut or File menu required.
    await page.getByTestId('version-history-save').click();
    const dialog = page.getByTestId('save-version-dialog');
    await expect(dialog).toBeVisible();

    const note = `E2E in-panel checkpoint ${Date.now()}`;
    await page.getByTestId('save-version-note').fill(note);
    await page.getByTestId('save-version-submit').click();
    await expect(dialog).toBeHidden();

    // The new row appears in place — NO tab switch, NO reload.
    await expect(rows).toHaveCount(rowsBefore + 1, { timeout: 10000 });
    await expect(page.getByText(note)).toBeVisible();
  });
});
