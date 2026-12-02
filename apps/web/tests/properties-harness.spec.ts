import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Properties-panel rebuild — durable verification gate.
 *
 * Fabric-canvas element selection isn't drivable from the harness, so
 * the panel is verified against /dev/properties-harness (real sections,
 * mock fixtures — see that route). This spec institutionalises the
 * agreed approach: structure + interaction + the authenticated axe
 * gate (CDN-injected axe-core, the project's standing a11y method) in
 * BOTH themes.
 *
 * Run against the running stack:
 *   WEB_BASE_URL=http://localhost:4401 API_BASE_URL=http://localhost:4400 \
 *     pnpm --filter @vewport/web test:e2e -- properties-harness
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';
const AXE_CDN = 'https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js';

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

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  // Appearance (theme) controls now live on the Preferences settings sub-page.
  await page.goto('/settings/preferences');
  await page.getByTestId(`theme-option-${theme}`).click();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const r = document.documentElement;
        return r.classList.contains('light') ||
          r.getAttribute('data-theme') === 'light'
          ? 'light'
          : r.getAttribute('data-theme') ?? 'dark';
      }),
    )
    .toBe(theme);
}

async function axeViolations(page: Page): Promise<string[]> {
  await page.addScriptTag({ url: AXE_CDN });
  return page.evaluate(async () => {
    const w = window as unknown as {
      axe: {
        run: (
          ctx: Document,
          opts: unknown,
        ) => Promise<{ violations: Array<{ id: string }> }>;
      };
    };
    const r = await w.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] },
    });
    return r.violations.map((v) => v.id);
  });
}

test.describe('Properties harness — structure, interaction, a11y', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    const session = await adminLoginApi(api);
    context = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(context, session);
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await context?.close();
    await api?.dispose();
  });

  test('renders the real sections for every fixture', async () => {
    await page.goto('/dev/properties-harness');
    for (const key of [
      'text',
      'image',
      'video',
      'shape',
      'widget-clock',
      'widget-countdown',
    ]) {
      await expect(page.getByTestId(`harness-${key}`)).toBeVisible();
    }
  });

  test('Tier-1 Layout is an always-visible heading (no collapse)', async () => {
    const card = page.getByTestId('harness-text');
    // A static <h3> "Layout", not a collapse <button>.
    await expect(
      card.getByRole('heading', { name: 'Layout' }),
    ).toBeVisible();
    await expect(
      card.getByRole('button', { name: 'Layout' }),
    ).toHaveCount(0);
  });

  test('Rotation/Opacity are Sliders (range + numeric companion)', async () => {
    const card = page.getByTestId('harness-text');
    const rot = card.getByTestId('prop-rot');
    await expect(rot.locator('input[type="range"]')).toBeVisible();
    await expect(card.getByTestId('prop-rot-input')).toBeVisible();
    await expect(rot).toContainText('0°');
    await expect(rot).toContainText('360°');
    await expect(
      card.getByTestId('prop-opacity').locator('input[type="range"]'),
    ).toBeVisible();
  });

  test('Tier-3 "Show more" toggles the advanced text fields', async () => {
    const card = page.getByTestId('harness-text');
    const showMore = card.getByRole('button', { name: /Show more/i });
    await expect(showMore).toBeVisible();
    await expect(card.getByText('Line ht')).toHaveCount(0);

    await showMore.click();
    await expect(card.getByText('Line ht')).toBeVisible();
    await expect(card.getByText('Letter sp')).toBeVisible();

    await card.getByRole('button', { name: /Show less/i }).click();
    await expect(card.getByText('Line ht')).toHaveCount(0);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`axe: 0 WCAG2A/AA violations — ${theme} theme`, async () => {
      await setTheme(page, theme);
      await page.goto('/dev/properties-harness');
      const card = page.getByTestId('harness-text');
      await expect(card).toBeVisible();
      // Expand the disclosure so advanced fields are in the audited DOM.
      // AdvancedFields open-state persists in uiStore, so a prior test
      // may have left it open — only click when still collapsed.
      const showMore = card.getByRole('button', { name: /Show more/i });
      if ((await showMore.count()) > 0) {
        await showMore.click();
      }
      await expect(card.getByText('Line ht')).toBeVisible();
      const ids = await axeViolations(page);
      expect(ids, `axe violations (${theme}): ${ids.join(', ')}`).toEqual([]);
    });
  }
});
