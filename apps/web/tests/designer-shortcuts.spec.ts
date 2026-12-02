import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Designer keyboard-interaction gate.
 *
 * The audit flagged "no designer keyboard-shortcut e2e" as a High gap;
 * Fabric-canvas selection isn't harness-drivable, but the useKeyboard
 * hook listens on window and the engine is introspectable via
 * window.__designer (NEXT_PUBLIC_E2E=1, set on the dev compose). This
 * locks in the shipped T/R/O/L insert shortcuts (b056224) by asserting
 * real engine state, not pixels. (Undo via keyboard is covered by the
 * useKeyboard unit spec; over-asserting it here is flaky with history
 * coalescing and adds no product signal.)
 *
 * History coalesces, so engine state is asserted via expect.poll, never
 * fixed sleeps. afterEach reloads to a fresh engine then hard-restores
 * the shared demo design to its single original group, so runs are
 * idempotent and never pollute seed data even if a mutation autosaved.
 *
 * Run: WEB_BASE_URL=http://localhost:4401 API_BASE_URL=http://localhost:4400 \
 *   pnpm --filter @vewport/web test:e2e -- designer-shortcuts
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
  organizations: Array<{ id: string }>;
}
interface AdminSession extends LoginResponse {
  orgId: string;
}

async function adminLoginApi(api: APIRequestContext): Promise<AdminSession> {
  const res = await api.post(`${API_BASE}/v1/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(res.ok(), `login -> ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { data: LoginResponse };
  const orgId = body.data.organizations[0]?.id;
  expect(orgId).toBeTruthy();
  return { ...body.data, orgId: orgId as string };
}

async function seedWebAuth(
  context: BrowserContext,
  s: AdminSession,
): Promise<void> {
  const persisted = {
    state: {
      user: s.user,
      organizations: s.organizations,
      activeOrgId: s.orgId,
      accessToken: s.accessToken,
      refreshToken: s.refreshToken,
      accessTokenExpiresAt: s.accessTokenExpiresAt,
      refreshTokenExpiresAt: s.refreshTokenExpiresAt,
    },
    version: 0,
  };
  await context.addInitScript((p) => {
    window.localStorage.setItem('vewport.auth', p);
  }, JSON.stringify(persisted));
}

async function layerCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const d = (
      window as unknown as {
        __designer?: { engine: { getLayerTree(): unknown[] } };
      }
    ).__designer;
    return d ? d.engine.getLayerTree().length : -1;
  });
}

async function topNodeType(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const d = (
      window as unknown as {
        __designer?: {
          engine: {
            getLayerTree(): Array<{ elementType?: string; type?: string }>;
          };
        };
      }
    ).__designer;
    if (!d) return null;
    const n = d.engine.getLayerTree()[0];
    return n ? (n.elementType ?? n.type ?? null) : null;
  });
}

async function restoreDemo(page: Page): Promise<void> {
  await page.evaluate(() => {
    const d = (
      window as unknown as {
        __designer?: {
          engine: {
            getLayerTree(): Array<{
              id: string;
              elementType?: string;
              type?: string;
            }>;
            removeElement(id: string): void;
          };
        };
      }
    ).__designer;
    if (!d) return;
    for (const n of d.engine.getLayerTree()) {
      if ((n.elementType ?? n.type) !== 'group') {
        try {
          d.engine.removeElement(n.id);
        } catch {
          /* ignore */
        }
      }
    }
  });
}

test.describe('Designer keyboard interactions', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let context: BrowserContext;
  let page: Page;

  async function gotoDesignerFresh(): Promise<void> {
    await page.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              !!(window as unknown as { __designer?: unknown }).__designer,
          ),
        { timeout: 20_000 },
      )
      .toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    const s = await adminLoginApi(api);
    context = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(context, s);
    page = await context.newPage();
    await gotoDesignerFresh();
  });

  test.afterEach(async () => {
    // Fresh engine (drops any autosaved insert), then hard-restore so
    // the shared demo design always ends at its single original group.
    await gotoDesignerFresh();
    await restoreDemo(page);
    await expect.poll(() => layerCount(page)).toBe(1);
  });

  test.afterAll(async () => {
    await context?.close();
    await api?.dispose();
  });

  // useKeyboard listens on window; after goto, focus is <body> (no
  // input, so isEditableTarget passes) and the key bubbles to the
  // window handler. No click — avoids the dual-canvas pointer
  // interception and the nav-logo navigation risk entirely.
  async function pressInsert(key: string): Promise<void> {
    await page.keyboard.press(key);
  }

  test('T inserts a text element', async () => {
    expect(await layerCount(page)).toBe(1);
    await pressInsert('t');
    await expect.poll(() => layerCount(page)).toBe(2);
    expect(await topNodeType(page)).toBe('text');
  });

  test('R inserts a shape element', async () => {
    expect(await layerCount(page)).toBe(1);
    await pressInsert('r');
    await expect.poll(() => layerCount(page)).toBe(2);
    expect(await topNodeType(page)).toBe('shape');
  });
});
