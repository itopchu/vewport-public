import { test, expect, request, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

/**
 * Full-stack Screen lifecycle E2E (Session 2.5).
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (the dev stack: api 4400 / web 4401 / player 4402)
 *   - run once after `docker compose up`, before the e2e suite:
 *       pnpm smoke:e2e:setup   # installs Playwright chromium + OS deps in the web container
 *   - override any base with API_BASE_URL / WEB_BASE_URL / PLAYER_BASE_URL
 *     (defaults below match the docker-dev host ports)
 *
 * The API MUST be started with the fast-offline-grace override or the final
 * offline-flip assertion will time out (the default is the 90s prod grace,
 * and that assertion allows 20s). Both vars are threaded through
 * docker-compose.yml, so for the containerised stack:
 *   OFFLINE_GRACE_MS=5000 OFFLINE_GRACE_INTERVAL_MS=2000 docker compose up -d api
 * or, running the api natively:
 *   OFFLINE_GRACE_MS=5000 OFFLINE_GRACE_INTERVAL_MS=2000 pnpm --filter @vewport/api dev
 *
 * RUNNING THIS SUITE FROM INSIDE THE WEB CONTAINER: the suite and the app
 * bundles it drives both address the stack at the HOST ports (localhost:4400 /
 * :4402), which resolve to the container's own empty loopback. Start the shim
 * first or every mutation fails with "Failed to fetch":
 *   docker compose cp apps/web/tests/support/loopback-shim.js web:/tmp/shim.js
 *   docker compose exec -d web node /tmp/shim.js
 * It must be restarted whenever the web container restarts.
 *
 * The seeded org is on the FREE plan (1-screen cap). The test deletes all
 * existing screens during setup so the UI "Add screen" flow can fresh-create
 * one under the cap — this mirrors the real operator flow of add/remove
 * rather than mutating the seed's plan column.
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
const PLAYER_BASE = process.env['PLAYER_BASE_URL'] ?? 'http://localhost:4402';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';
const E2E_GROUP_NAME = 'E2E Group';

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

function authHeaders(session: AdminSession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    'X-Org-Id': session.orgId,
    'Content-Type': 'application/json',
  };
}

async function deleteAllScreens(api: APIRequestContext, session: AdminSession): Promise<void> {
  const res = await api.get(`${API_BASE}/v1/screens?pageSize=100`, { headers: authHeaders(session) });
  expect(res.ok(), `GET /v1/screens -> ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as { data: Array<{ id: string }> };
  for (const screen of body.data) {
    const del = await api.delete(`${API_BASE}/v1/screens/${screen.id}`, { headers: authHeaders(session) });
    expect(del.ok() || del.status() === 404, `DELETE /v1/screens/${screen.id} -> ${del.status()}`).toBeTruthy();
  }
}

async function ensureGroup(api: APIRequestContext, session: AdminSession, name: string): Promise<string> {
  const list = await api.get(`${API_BASE}/v1/screen-groups`, { headers: authHeaders(session) });
  expect(list.ok(), `GET /v1/screen-groups -> ${list.status()}`).toBeTruthy();
  const body = (await list.json()) as { data: Array<{ id: string; name: string }> };
  const existing = body.data.find((g) => g.name === name);
  if (existing) return existing.id;
  const create = await api.post(`${API_BASE}/v1/screen-groups`, {
    headers: authHeaders(session),
    data: { name },
  });
  expect(create.ok(), `POST /v1/screen-groups -> ${create.status()}`).toBeTruthy();
  const created = (await create.json()) as { data: { id: string } };
  return created.data.id;
}

/**
 * Switch the player to manual code entry and return the input.
 *
 * Since the pairing inversion the player DISPLAYS its own code by default, so
 * `getByLabel('Pairing code')` resolves to a read-only <div> there and any
 * fill() throws "Element is not an <input>". The operator-shows-code direction
 * this suite drives lives behind the player's own legacy toggle.
 */
async function playerCodeInput(playerPage: Page) {
  const legacyToggle = playerPage.getByRole('button', {
    name: /Have a code from your dashboard/i,
  });
  if (await legacyToggle.isVisible().catch(() => false)) {
    await legacyToggle.click();
  }
  const input = playerPage.getByLabel('Pairing code', { exact: true });
  await expect(input).toBeVisible({ timeout: 10_000 });
  return input;
}

/** Seed the admin's localStorage so the web app boots already authenticated.
 *  Reuses the session from `adminLoginApi` — a second login would hit the
 *  auth throttler (5 req / 60s per Decision #31). */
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
  // Suppress the onboarding nav tour. `OnboardingTourLauncher` auto-offers it
  // 600ms after load whenever `tourCompletion.nav !== true`, and that flag
  // lives in `vewport.ui` — a DIFFERENT localStorage key from the auth blob.
  // A fresh Playwright context therefore always re-offered the tour, whose
  // popover intercepts the Add-screen modal's Name field. Server-side
  // onboarding being `completed` does not suppress it.
  const persistedUi = {
    state: { tourCompletion: { nav: true }, tourCompleted: true },
    version: 0,
  };
  await context.addInitScript(
    (payload: { auth: string; ui: string }) => {
      window.localStorage.setItem('vewport.auth', payload.auth);
      window.localStorage.setItem('vewport.ui', payload.ui);
    },
    { auth: JSON.stringify(persisted), ui: JSON.stringify(persistedUi) },
  );
}

test.describe('Screen lifecycle', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let groupId: string;
  let adminContext: BrowserContext;
  let adminPage: Page;
  let playerContext: BrowserContext;
  let playerPage: Page;
  let createdScreenId: string;
  let pairingCode: string;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    await deleteAllScreens(api, session);
    groupId = await ensureGroup(api, session, E2E_GROUP_NAME);

    adminContext = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(adminContext, session);
    adminPage = await adminContext.newPage();

    playerContext = await browser.newContext();
    playerPage = await playerContext.newPage();
    // Reset any prior player token so we hit the PairingScreen.
    await playerPage.goto(PLAYER_BASE);
    await playerPage.evaluate(() => {
      window.localStorage.removeItem('vewport.player.token');
      window.localStorage.removeItem('vewport.player.screen');
      window.localStorage.removeItem('vewport.player.config');
    });
  });

  test.afterAll(async () => {
    await playerContext?.close();
    await adminContext?.close();
    if (session) {
      await deleteAllScreens(api, session).catch(() => undefined);
    }
    await api?.dispose();
  });

  test('admin lands on /screens after seeded login', async () => {
    await adminPage.goto('/screens');
    await expect(adminPage.getByRole('heading', { name: /Screens/i })).toBeVisible();
  });

  test('add screen reveals pairing code', async () => {
    await adminPage.getByRole('button', { name: 'Add screen' }).first().click();
    await expect(adminPage.getByRole('heading', { name: 'Add screen' })).toBeVisible();

    await adminPage.getByLabel('Name').fill('E2E Screen');
    // Orientation defaults to LANDSCAPE; preset defaults to fhd-landscape.

    await adminPage.getByRole('button', { name: 'Create screen' }).click();

    await expect(adminPage.getByRole('heading', { name: 'Screen created' })).toBeVisible();

    // Pairing inverted in d7e0c9b3: by default the DEVICE shows a code and the
    // operator types it here, so this step now opens on a code INPUT whose
    // textContent is always "". The legacy direction — the dashboard mints and
    // displays a code for a keyboard-equipped device — lives behind this
    // toggle, and it is the direction the rest of this chain exercises.
    await adminPage.getByRole('button', { name: /Show a code instead/i }).click();

    const codeEl = adminPage.getByLabel('Pairing code', { exact: true });
    await expect(codeEl).toBeVisible({ timeout: 10_000 });
    // The code is minted on demand when this view opens, so wait for the real
    // value rather than reading the empty placeholder frame.
    await expect(codeEl).toHaveText(/[2-9A-HJKMNP-Z]/, { timeout: 10_000 });
    const raw = (await codeEl.textContent())?.trim() ?? '';
    pairingCode = raw.replace(/-/g, '');
    expect(pairingCode).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);

    // Record the screen id from the API so we can navigate directly after the
    // modal closes — the list route does not expose a stable selector for the
    // just-created row beyond its name.
    const list = await api.get(`${API_BASE}/v1/screens?pageSize=10`, { headers: authHeaders(session) });
    const body = (await list.json()) as { data: Array<{ id: string; name: string }> };
    const created = body.data.find((s) => s.name === 'E2E Screen');
    expect(created, 'created screen not present in GET /v1/screens').toBeTruthy();
    createdScreenId = (created as { id: string }).id;
  });

  test('player pairs and admin sees Online within 2s', async () => {
    await playerPage.goto(PLAYER_BASE);
    const input = await playerCodeInput(playerPage);
    await input.fill(pairingCode);
    await playerPage.getByRole('button', { name: 'Pair screen' }).click();

    // Once paired the PlayerView mounts content-root / overlay-root.
    await expect(playerPage.locator('[data-sc-role="content-root"]')).toBeVisible({ timeout: 15_000 });

    // Close the pairing modal so the list row is visible, then assert Online.
    await adminPage.keyboard.press('Escape');
    await adminPage.goto('/screens');
    const row = adminPage.locator('a', { hasText: 'E2E Screen' }).first();
    await expect(row.getByText('Online', { exact: true })).toBeVisible({ timeout: 2_500 });
  });

  test('Identify command shows overlay on player', async () => {
    await adminPage.goto(`/screens/${createdScreenId}`);
    // There is no "Commands" tab any more — the detail page's tabs became a
    // link rail, and Identify is a top-bar action available on every section.
    await adminPage.getByRole('button', { name: 'Identify' }).click();

    await expect(playerPage.locator('[data-sc-role="identify-overlay"]')).toBeVisible({ timeout: 5_000 });
  });

  test('regenerate code disconnects the player', async () => {
    // Stateful continuation: the preceding test now leaves the browser on
    // /settings, and "Regenerate pairing code" lives in the Overview-only
    // PairingAccessCard. Without this goto the button is simply not on the
    // page — a break the settings split introduces in a test that otherwise
    // has nothing to do with settings.
    await adminPage.goto(`/screens/${createdScreenId}`);
    // The screen is PAIRED at this point, and a paired screen is LOCKED — the
    // regenerate view refuses with "Unlock it before generating a new pairing
    // code". Unlocking is itself the disconnect (it drops the bound device),
    // so it is a required step of this flow, not test scaffolding.
    // A paired screen is LOCKED, and the regenerate view refuses one outright:
    // "Unlock it before generating a new pairing code". Unlocking is setup for
    // what this test actually covers (regenerate -> the player loses its
    // token), so it goes through the API, alongside the group/screen setup this
    // suite already does there. POST /unlock is idempotent by contract.
    const unlockRes = await api.post(`${API_BASE}/v1/screens/${createdScreenId}/unlock`, {
      headers: authHeaders(session),
    });
    expect(unlockRes.ok(), `POST /v1/screens/:id/unlock -> ${unlockRes.status()}`).toBeTruthy();
    await adminPage.reload();

    // Regenerating a code lives in the top bar's overflow menu.
    await adminPage.getByRole('button', { name: 'More actions' }).click();
    await adminPage.getByRole('menuitem', { name: 'Regenerate pairing code' }).click();
    // That opens on the scan view; the legacy mint-and-show direction is
    // behind the same toggle the create flow uses.
    await adminPage.getByRole('button', { name: /Show a code instead/i }).click();
    // Opening that view regenerates; the fresh code invalidates the player's
    // token (Decision #46: regenerate IS revocation).
    const newCodeEl = adminPage.getByLabel('Pairing code', { exact: true });
    await expect(newCodeEl).toBeVisible({ timeout: 10_000 });
    await expect(newCodeEl).toHaveText(/[2-9A-HJKMNP-Z]/, { timeout: 10_000 });
    const freshRaw = (await newCodeEl.textContent())?.trim() ?? '';
    pairingCode = freshRaw.replace(/-/g, '');
    expect(pairingCode).toMatch(/^[2-9A-HJKMNP-Z]{6}$/);

    // Player falls back: old token is dead, reload lands on PairingScreen.
    await playerPage.goto(PLAYER_BASE);
    await playerCodeInput(playerPage);

    await adminPage.keyboard.press('Escape');
  });

  test('re-paired screen flips to Offline after player disconnect', async () => {
    // Re-pair with the fresh code so the screen status flips back to online —
    // the offline-grace sweep only transitions `online → offline` (screens
    // service `markOfflineStale` filter). Without this step the screen stays
    // in `pairing` after regenerate and never flips to offline.
    // Ensure player is on PairingScreen (state reset) — test 6 leaves it here,
    // but an explicit nav re-mounts and clears any residual submitting state.
    await playerPage.goto(PLAYER_BASE);
    const input = await playerCodeInput(playerPage);
    await input.fill(pairingCode);
    await expect(playerPage.getByRole('button', { name: 'Pair screen' })).toBeEnabled({ timeout: 5_000 });
    await playerPage.getByRole('button', { name: 'Pair screen' }).click();
    await expect(playerPage.locator('[data-sc-role="content-root"]')).toBeVisible({ timeout: 15_000 });

    await adminPage.goto('/screens');
    const row = adminPage.locator('a', { hasText: 'E2E Screen' }).first();
    await expect(row.getByText('Online', { exact: true })).toBeVisible({ timeout: 5_000 });

    // Kill the player: close the page so heartbeats stop and the WS drops.
    await playerPage.close();

    // Confirm server-side offline flip first via direct API poll — isolates
    // sweep correctness from dashboard WS propagation.
    await expect
      .poll(
        async () => {
          const res = await api.get(`${API_BASE}/v1/screens/${createdScreenId}`, {
            headers: authHeaders(session),
          });
          const body = (await res.json()) as { data: { status: string } };
          return body.data.status;
        },
        { timeout: 20_000, intervals: [1000] },
      )
      .toBe('offline');

    // Then assert the UI caught the flip. Allow a final short window for the
    // dashboard WS to propagate into the row.
    await expect(row.getByText('Offline', { exact: true })).toBeVisible({ timeout: 15_000 });
  });
});

/**
 * Settings sub-routes.
 *
 * Deliberately a SEPARATE describe with its own API-created fixture rather
 * than a continuation of the lifecycle chain above. That chain is serial and
 * pairs a real device; when any earlier step fails, every later test is
 * skipped — which silently took this change's own coverage with it. These
 * assertions need only a screen row, so they create one over the API and stay
 * independent of the pairing flow.
 */
test.describe('Screen settings sub-routes', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let groupId: string;
  let adminContext: BrowserContext;
  let adminPage: Page;
  let screenId: string;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    groupId = await ensureGroup(api, session, E2E_GROUP_NAME);

    const create = await api.post(`${API_BASE}/v1/screens`, {
      headers: authHeaders(session),
      data: {
        name: 'E2E Settings Screen',
        orientation: 'landscape',
        resolutionW: 1920,
        resolutionH: 1080,
      },
    });
    expect(create.ok(), `POST /v1/screens -> ${create.status()}`).toBeTruthy();
    // POST /v1/screens returns `{ data: { screen, pairing } }` — the screen is
    // nested alongside the freshly minted pairing code, NOT at `data.id`.
    const created = (await create.json()) as { data: { screen: { id: string } } };
    screenId = created.data.screen.id;
    expect(screenId, 'create response missing data.screen.id').toBeTruthy();

    adminContext = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(adminContext, session);
    adminPage = await adminContext.newPage();
  });

  test.afterAll(async () => {
    await adminContext?.close();
    if (session && screenId) {
      await api
        .delete(`${API_BASE}/v1/screens/${screenId}`, { headers: authHeaders(session) })
        .catch(() => undefined);
    }
    await api?.dispose();
  });

  test('assign group via Settings → General', async () => {
    // Settings is a real route now, not a tab on the detail page. Navigate
    // directly instead of clicking a trigger that no longer exists. The id is
    // the screen UUID — `ScreenIdPipe` accepts a UUID or a slug, so either
    // resolves the same screen.
    await adminPage.goto(`/screens/${screenId}/settings`);
    await adminPage.getByLabel('Group').selectOption({ label: E2E_GROUP_NAME });
    await adminPage.getByRole('button', { name: 'Save changes' }).click();
    await expect(adminPage.getByText(/Settings saved/i)).toBeVisible({ timeout: 5_000 });

    // Verify server-side.
    const res = await api.get(`${API_BASE}/v1/screens/${screenId}`, {
      headers: authHeaders(session),
    });
    const body = (await res.json()) as { data: { currentGroupId: string | null } };
    expect(body.data.currentGroupId).toBe(groupId);
  });

  test('settings sub-routes are directly deep-linkable', async () => {
    // Deep-linkability is the entire point of the split: before it, Display
    // was local tab state with no URL and could only be reached by clicking.
    await adminPage.goto(`/screens/${screenId}/settings/display`);

    await expect(adminPage.getByTestId('settings-section-display')).toBeVisible({
      timeout: 5_000,
    });
    // The unified rail resolves the active item from the route even though the
    // URL carries a UUID while the nav hrefs are built from the slug.
    await expect(adminPage.getByTestId('screen-detail-nav-display')).toHaveAttribute(
      'aria-current',
      'page',
    );
    // Overview and General are both index routes sharing this rail, so the
    // exact-match discipline is what keeps them dark here.
    await expect(adminPage.getByTestId('screen-detail-nav-overview')).not.toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(adminPage.getByTestId('screen-detail-nav-general')).not.toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('renaming the slug preserves the settings sub-route', async () => {
    // The pre-split code rewrote the address bar to `/screens/<slug>` on any
    // save that changed the slug. Under sub-routes that silently dropped
    // `/settings/advanced`, so a reload landed the operator on Overview.
    await adminPage.goto(`/screens/${screenId}/settings/advanced`);
    const slugField = adminPage.getByLabel(/URL slug/i);
    await expect(slugField).toBeVisible({ timeout: 5_000 });

    const nextSlug = `e2e-settings-renamed-${Date.now()}`;
    await slugField.fill(nextSlug);
    await adminPage.getByRole('button', { name: 'Save changes' }).click();
    await expect(adminPage.getByText(/Settings saved/i)).toBeVisible({ timeout: 5_000 });

    await expect(adminPage).toHaveURL(new RegExp(`/screens/${nextSlug}/settings/advanced$`));
  });
});
