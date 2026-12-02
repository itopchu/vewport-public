import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
} from '@playwright/test';

/**
 * Session 6.2 — Track C / C10. Dedicated happy-path E2E for the 6.1 slug-URL
 * pairing flow:
 *
 *   admin login → create screen in modal → capture code + player URL
 *     → open the player at that URL in a second browser context
 *     → enter the code → assert PlayerView loads (pairing screen dismissed)
 *     → assert the admin list eventually shows the screen Online.
 *
 * The existing `screens.spec.ts` covers the full lifecycle (regenerate +
 * offline flip + commands). This spec keeps to the minimum happy path so a
 * future refactor of either the modal or the pairing UI can be smoke-tested
 * quickly without standing up the 7-step `serial` suite.
 *
 * Assumed stack (same as screens.spec.ts — the operator must start these
 * manually, Playwright is not invoked from CI yet):
 *   - docker compose up (the dev stack: api 4400 / web 4401 / player 4402)
 *   - override any base with API_BASE_URL / WEB_BASE_URL / PLAYER_BASE_URL
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
// The player origin the dashboard renders into the pairing-URL link. Defaults
// to the docker-dev player port; override with PLAYER_BASE_URL to match the
// stack under test (must equal the api's NEXT_PUBLIC_PLAYER_URL / PLAYER_URL).
const PLAYER_BASE = process.env['PLAYER_BASE_URL'] ?? 'http://localhost:4402';
// Escape for embedding in the RegExp literals below.
const PLAYER_BASE_RE = PLAYER_BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';
const SCREEN_NAME = 'E2E Pair Flow Screen';

interface LoginData {
  user: unknown;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
  organizations: Array<{ id: string; name: string; role: string }>;
}

interface AdminSession extends LoginData {
  orgId: string;
}

async function adminLogin(api: APIRequestContext): Promise<AdminSession> {
  const res = await api.post(API_BASE + '/v1/auth/login', {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(res.ok(), 'POST /v1/auth/login -> ' + String(res.status())).toBeTruthy();
  const body = (await res.json()) as { data: LoginData };
  const orgId = body.data.organizations[0]?.id;
  expect(orgId, 'login response missing organizations[0].id').toBeTruthy();
  return { ...body.data, orgId: orgId as string };
}

function authHeaders(session: AdminSession): Record<string, string> {
  return {
    Authorization: 'Bearer ' + session.accessToken,
    'X-Org-Id': session.orgId,
    'Content-Type': 'application/json',
  };
}

async function deleteScreenByName(
  api: APIRequestContext,
  session: AdminSession,
  name: string,
): Promise<void> {
  const res = await api.get(API_BASE + '/v1/screens?pageSize=100', {
    headers: authHeaders(session),
  });
  if (!res.ok()) return;
  const body = (await res.json()) as { data: Array<{ id: string; name: string }> };
  for (const s of body.data) {
    if (s.name === name) {
      await api
        .delete(API_BASE + '/v1/screens/' + s.id, { headers: authHeaders(session) })
        .catch(() => undefined);
    }
  }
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

test.describe('Screen pairing flow (6.1 slug URL)', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;

  test.beforeAll(async () => {
    api = await request.newContext();
    session = await adminLogin(api);
    // Remove any residue from a prior run so the FREE plan cap doesn't block.
    await deleteScreenByName(api, session, SCREEN_NAME);
  });

  test.afterAll(async () => {
    if (session) {
      await deleteScreenByName(api, session, SCREEN_NAME).catch(() => undefined);
    }
    await api?.dispose();
  });

  test('admin creates a screen; player pairs via slug URL and goes Online', async ({
    browser,
  }) => {
    const adminContext = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(adminContext, session);
    const adminPage = await adminContext.newPage();

    // 1. Admin opens /screens and kicks off the Add flow.
    await adminPage.goto('/screens');
    await expect(
      adminPage.getByRole('heading', { name: /Screens/i }),
    ).toBeVisible();
    await adminPage.getByRole('button', { name: 'Add screen' }).first().click();
    await expect(
      adminPage.getByRole('heading', { name: 'Add screen' }),
    ).toBeVisible();

    await adminPage.getByLabel('Name').fill(SCREEN_NAME);
    await adminPage.getByRole('button', { name: 'Create screen' }).click();

    // 2. Modal flips to the "Screen created" view. Grab both the code and
    //    the full player URL (the 6.1 slug URL — never the raw UUID).
    await expect(
      adminPage.getByRole('heading', { name: 'Screen created' }),
    ).toBeVisible();
    const codeEl = adminPage.getByLabel('Pairing code', { exact: true });
    await expect(codeEl).toBeVisible();
    const rawCode = ((await codeEl.textContent()) ?? '').trim();
    const code = rawCode.replace(/-/g, '');
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);

    const playerHost = PLAYER_BASE.replace(/^https?:\/\//, '');
    const playerLink = adminPage
      .getByRole('link', { name: new RegExp(playerHost, 'i') })
      .first();
    await expect(playerLink).toBeVisible();
    const playerUrl = await playerLink.getAttribute('href');
    // Slug format: lowercase-kebab name + uppercase 4-char disambiguation
    // suffix (e.g. "e2e-pair-flow-screen-FKE3").
    expect(playerUrl).toMatch(
      new RegExp(`^${PLAYER_BASE_RE}/[a-z0-9-]+-[A-Z0-9]{2,8}$`),
    );

    // 3. Open the player at the slug URL in a second context.
    const playerContext = await browser.newContext();
    const playerPage = await playerContext.newPage();
    await playerPage.goto(playerUrl as string);
    // Ensure a clean player state so we always land on PairingScreen.
    await playerPage.evaluate(() => {
      const keys = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith('vewport.player.')) keys.push(key);
      }
      for (const k of keys) window.localStorage.removeItem(k);
    });
    await playerPage.reload();

    const codeInput = playerPage.getByLabel('Pairing code', { exact: true });
    await expect(codeInput).toBeVisible({ timeout: 15_000 });
    await codeInput.fill(code);
    await playerPage.getByRole('button', { name: 'Pair screen' }).click();

    // 4. Once paired the PlayerView mounts the content-root node.
    await expect(
      playerPage.locator('[data-sc-role="content-root"]'),
    ).toBeVisible({ timeout: 15_000 });

    // 5. Back on the admin tab the newly-paired screen eventually shows Online.
    await adminPage.keyboard.press('Escape');
    await adminPage.goto('/screens');
    const row = adminPage.locator('a', { hasText: SCREEN_NAME }).first();
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row.getByText('Online', { exact: true })).toBeVisible({
      timeout: 15_000,
    });

    await playerContext.close();
    await adminContext.close();
  });
});
