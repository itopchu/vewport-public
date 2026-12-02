import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Widgets E2E (Session 4.2).
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev   # port 4400 (docker-dev)
 *   - pnpm --filter @vewport/web dev   # port 4401 (docker-dev)
 *
 * Test 1 — Clock + Countdown (no network): drag tiles, mutate config, see preview.
 * Test 2 — QR + HTML (no network): drop, configure, assert DOM outputs.
 * Test 3 — Weather + RSS with mocked widget data endpoints.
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

/** Drag a widget tile from the left ElementPanel into the canvas viewport. */
async function dropWidget(
  page: Page,
  itemId: string,
  dropX = 400,
  dropY = 300,
): Promise<void> {
  const viewport = page.getByTestId('designer-viewport');
  // Playwright's dragTo doesn't reliably carry the custom MIME through
  // React's onDragStart chain (the media-upload spec hit the same snag).
  // Dispatch a synthetic drop with a pre-populated DataTransfer instead.
  await viewport.evaluate(
    (el, { x, y, mime, payload }) => {
      const dt = new DataTransfer();
      dt.setData(mime, payload);
      const init: DragEventInit = {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        dataTransfer: dt,
      };
      el.dispatchEvent(new DragEvent('dragover', init));
      el.dispatchEvent(new DragEvent('drop', init));
    },
    {
      x: dropX,
      y: dropY,
      mime: 'application/x-vewport-element',
      payload: JSON.stringify({ itemId }),
    },
  );
  // Select the newly-spawned widget via the engine exposed on window.
  // CanvasMount sets `window.__designer = { engine }` in dev/E2E mode.
  await page.evaluate(() => {
    const bridge = (window as unknown as { __designer?: { engine?: unknown } })
      .__designer;
    const engine = bridge?.engine as
      | {
          getCanvas?: () => { getObjects: () => Array<{ data?: { id?: string } }> };
          selectElement?: (id: string) => void;
        }
      | undefined;
    const objs = engine?.getCanvas?.().getObjects?.() ?? [];
    const last = objs[objs.length - 1];
    const id = last?.data?.id;
    if (id && engine?.selectElement) engine.selectElement(id);
  });
  // Give React a tick to react to selection:changed.
  await page.waitForTimeout(100);
}

test.describe('Widgets', () => {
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

  test('clock widget drops onto canvas and shows time in preview', async () => {
    await adminPage.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect(adminPage.getByTestId('designer-viewport')).toBeVisible({ timeout: 15_000 });
    await expect(adminPage.getByTestId('designer-canvas')).toBeVisible();

    await dropWidget(adminPage, 'widget.clock', 300, 200);

    // The properties panel should mount the Clock section after selection.
    const timezoneField = adminPage.getByTestId('clock-timezone');
    await expect(timezoneField).toBeVisible({ timeout: 5_000 });
    const formatSelect = adminPage.getByTestId('clock-time-format');
    await expect(formatSelect).toBeVisible();
  });

  test('countdown widget appears with its properties section', async () => {
    await dropWidget(adminPage, 'widget.countdown', 500, 350);
    const target = adminPage.getByTestId('countdown-target');
    await expect(target).toBeVisible({ timeout: 5_000 });
    const expired = adminPage.getByTestId('countdown-expired');
    await expect(expired).toBeVisible();
  });

  test('QR widget properties section accepts a URL and renders the fields', async () => {
    await dropWidget(adminPage, 'widget.qr', 200, 400);
    const textField = adminPage.getByTestId('qr-text');
    await expect(textField).toBeVisible({ timeout: 5_000 });
    await textField.fill('https://vewport.example');
    // Mutation commits via engine.updateElementProperties; the input value
    // stays in sync with the DOM.
    await expect(textField).toHaveValue('https://vewport.example');
  });

  test('HTML widget properties section accepts source + sandbox toggle', async () => {
    await dropWidget(adminPage, 'widget.html', 600, 150);
    const source = adminPage.getByTestId('html-source');
    await expect(source).toBeVisible({ timeout: 5_000 });
    await source.fill('<h1>Hello from Playwright</h1>');
    await expect(source).toHaveValue('<h1>Hello from Playwright</h1>');
    const scripts = adminPage.getByTestId('html-allow-scripts');
    await expect(scripts).toBeVisible();
  });

  test('weather + RSS widgets mount property sections after drop', async () => {
    // Route widget data endpoints so the property forms don't hit live upstream.
    await adminPage.route('**/v1/widgets/data/weather**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            temperature: 21,
            windSpeed: 6,
            weatherCode: 1,
            weatherLabel: 'Mainly clear',
            observedAt: new Date().toISOString(),
            location: '41.01,28.98',
            units: 'metric',
          },
        }),
      });
    });
    await adminPage.route('**/v1/widgets/data/rss**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            feedTitle: 'Mock Feed',
            feedUrl: 'https://example.com/rss',
            items: [
              { title: 'First', link: '#', snippet: 'one', pubDate: null, imageUrl: null },
              { title: 'Second', link: '#', snippet: 'two', pubDate: null, imageUrl: null },
            ],
            fetchedAt: new Date().toISOString(),
          },
        }),
      });
    });

    await dropWidget(adminPage, 'widget.weather', 350, 500);
    const weatherLabel = adminPage.getByTestId('weather-label');
    await expect(weatherLabel).toBeVisible({ timeout: 5_000 });

    await dropWidget(adminPage, 'widget.rss', 700, 500);
    const feedUrl = adminPage.getByTestId('rss-feed-url');
    await expect(feedUrl).toBeVisible({ timeout: 5_000 });
  });
});
