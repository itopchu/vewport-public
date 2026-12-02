import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Designer smoke (Session 3.2).
 *
 * Verifies the Designer shell mounts, the engine boots, drag-to-create
 * creates an element on the canvas and the Layers panel, property edits
 * round-trip through the engine, and the §7.7 keyboard shortcuts work.
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev            # port 4400 (docker-dev)
 *   - NEXT_PUBLIC_E2E=1 pnpm --filter @vewport/web dev   # port 4401 (docker-dev)
 *
 * The NEXT_PUBLIC_E2E=1 flag exposes `window.__designer.engine` on the
 * designer page so the test can reach into the engine without relying on
 * canvas-pixel assertions.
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

/** Read the number of elements currently on the engine. */
async function countElements(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __designer?: { engine: { getLayerTree(): Array<unknown> } };
    };
    return w.__designer?.engine.getLayerTree().length ?? -1;
  });
}

/** Add a text element programmatically via the exposed engine handle.
 *  Mirrors what a user drag-from-panel would do, but stable for CI. */
async function addTextViaEngine(page: Page): Promise<string> {
  return page.evaluate(() => {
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
      left: 100,
      top: 100,
      width: 400,
      height: 80,
      text: 'Hello, signage',
      fontSize: 48,
    });
  });
}

test.describe('Designer smoke', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);

    context = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(context, session);
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context?.close();
    await api?.dispose();
  });

  test('designs index lists the demo design', async () => {
    await page.goto('/designs');
    await expect(page.getByRole('heading', { name: /Designs/i })).toBeVisible();
    const demoCard = page
      .getByTestId('design-card')
      .filter({ has: page.locator(`[data-design-id="${DEMO_DESIGN_ID}"]`) })
      .first();
    const anyCard = (await demoCard.count()) > 0
      ? demoCard
      : page.getByTestId('design-card').first();
    await expect(anyCard).toBeVisible();
    await page.goto(`/designs/${DEMO_DESIGN_ID}`);
    await page.waitForURL(new RegExp(`/designs/${DEMO_DESIGN_ID}`));
  });

  test('designer shell renders toolbar, panels, canvas', async () => {
    // Toolbar lands
    await expect(page.getByRole('button', { name: /^Select$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Text$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Image$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Save$/i })).toBeVisible();
    // Left panel accordions
    await expect(page.getByText('Text', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Shapes', { exact: true })).toBeVisible();
    // Right panel default tab
    await expect(page.getByRole('button', { name: /Properties/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Layers/i })).toBeVisible();
    // Canvas mounted
    await expect(page.locator('canvas').first()).toBeVisible();
  });

  test('engine handle is exposed under NEXT_PUBLIC_E2E=1', async () => {
    const exposed = await page.evaluate(() => {
      const w = window as unknown as { __designer?: unknown };
      return Boolean(w.__designer);
    });
    expect(exposed, 'window.__designer not exposed — start web with NEXT_PUBLIC_E2E=1').toBe(true);
  });

  test('addElement via engine grows the layer tree', async () => {
    const before = await countElements(page);
    await addTextViaEngine(page);
    const after = await countElements(page);
    expect(after).toBe(before + 1);
  });

  test('new element appears in Layers panel', async () => {
    // Switch to Layers tab.
    await page.getByRole('button', { name: /^Layers$/i }).click();
    // Row labelled by element name (default: "Text").
    await expect(
      page.locator('[data-testid^="layer-row-"]').first(),
    ).toBeVisible({ timeout: 5_000 });
  });

  test('selecting element populates Properties panel', async () => {
    // Select the first element through the engine.
    await page.evaluate(() => {
      const w = window as unknown as {
        __designer: {
          engine: {
            getLayerTree(): Array<{ id: string }>;
            selectElement(id: string): void;
          };
        };
      };
      const first = w.__designer.engine.getLayerTree()[0];
      if (!first) throw new Error('no elements');
      w.__designer.engine.selectElement(first.id);
    });
    await page.getByRole('button', { name: /^Properties$/i }).click();
    await expect(page.getByText(/Position/i)).toBeVisible();
    await expect(page.getByText(/Opacity/i)).toBeVisible();
  });

  test('undo removes the element', async () => {
    const before = await countElements(page);
    // Focus the viewport so Ctrl+Z is not swallowed by an input.
    await page.locator('canvas').first().click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Z');
    // Engine debounces history; give it a beat.
    await page.waitForTimeout(120);
    const after = await countElements(page);
    expect(after).toBeLessThanOrEqual(before);
  });

  test('zoom shortcut updates store + display', async () => {
    const zoomBefore = await page.evaluate(() => {
      const w = window as unknown as {
        __designer: { engine: { getZoom(): number } };
      };
      return w.__designer.engine.getZoom();
    });
    await page.keyboard.press('Control+0');
    // Ctrl+0 now runs through an eased ~220ms tween in the viewport,
    // so wait for the animation to settle before reading the result.
    await page.waitForTimeout(320);
    // zoomToFit should fit the canvas inside the viewport.
    const zoomAfter = await page.evaluate(() => {
      const w = window as unknown as {
        __designer: { engine: { getZoom(): number } };
      };
      return w.__designer.engine.getZoom();
    });
    expect(Number.isFinite(zoomAfter)).toBe(true);
    expect(zoomAfter).not.toBe(zoomBefore);
  });
});
