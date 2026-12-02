import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Player-renderer E2E gate (Session 3.4).
 *
 * Verifies the Phase 3 Player Integration closeout:
 *   - A design assigned via PUT /v1/screens/:id/design is pushed to the
 *     paired player over WebSocket.
 *   - The renderer mounts `.sc-stage` with one `[data-element-id]` child
 *     per object in the canvasJSON, preserving text content + font size.
 *   - Editing the design pushes a `content:updated` (reason=design-updated)
 *     and the player reconciles the change in place within <3s.
 *
 * Stack assumptions match `screens.spec.ts`:
 *   - docker-dev default ports: API 4400 / web 4401 / player 4402
 *     (override via API_BASE_URL / WEB_BASE_URL / PLAYER_BASE_URL)
 *   - docker compose infra up, seeded with the demo org (free plan, 1-screen cap)
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
const PLAYER_BASE = process.env['PLAYER_BASE_URL'] ?? 'http://localhost:4402';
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
  expect(orgId).toBeTruthy();
  return { ...body.data, orgId: orgId as string };
}

function authHeaders(session: AdminSession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    'X-Org-Id': session.orgId,
    'Content-Type': 'application/json',
  };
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

async function deleteAllScreens(api: APIRequestContext, session: AdminSession): Promise<void> {
  const res = await api.get(`${API_BASE}/v1/screens?pageSize=100`, { headers: authHeaders(session) });
  const body = (await res.json()) as { data: Array<{ id: string }> };
  for (const s of body.data) {
    await api.delete(`${API_BASE}/v1/screens/${s.id}`, { headers: authHeaders(session) });
  }
}

async function ensureDesign(api: APIRequestContext, session: AdminSession): Promise<string> {
  const list = await api.get(`${API_BASE}/v1/designs?pageSize=10`, { headers: authHeaders(session) });
  expect(list.ok()).toBeTruthy();
  const body = (await list.json()) as { data: Array<{ id: string; name: string }> };
  const existing = body.data[0];
  if (existing?.id) return existing.id;
  const create = await api.post(`${API_BASE}/v1/designs`, {
    headers: authHeaders(session),
    data: { name: 'E2E Render Design', width: 1920, height: 1080 },
  });
  expect(create.ok()).toBeTruthy();
  const created = (await create.json()) as { data: { id: string } };
  return created.data.id;
}

test.describe('Player renders assigned designs', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let adminContext: BrowserContext;
  let adminPage: Page;
  let playerContext: BrowserContext;
  let playerPage: Page;
  let screenId: string;
  let pairingCode: string;
  let designId: string;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    await deleteAllScreens(api, session);
    designId = await ensureDesign(api, session);

    // Create a screen and capture its pairing code so we can pair a fresh
    // player context without going through the web UI (faster + decoupled
    // from the screens.spec.ts flow).
    const create = await api.post(`${API_BASE}/v1/screens`, {
      headers: authHeaders(session),
      data: { name: 'E2E Render Screen' },
    });
    expect(create.ok()).toBeTruthy();
    const created = (await create.json()) as {
      data: { screen: { id: string }; pairing: { code: string } };
    };
    screenId = created.data.screen.id;
    pairingCode = created.data.pairing.code;

    adminContext = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(adminContext, session);
    adminPage = await adminContext.newPage();

    playerContext = await browser.newContext();
    playerPage = await playerContext.newPage();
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
    if (session) await deleteAllScreens(api, session).catch(() => undefined);
    await api?.dispose();
  });

  test('player pairs and shows placeholder', async () => {
    await playerPage.goto(PLAYER_BASE);
    const input = playerPage.getByLabel('Pairing code', { exact: true });
    await expect(input).toBeVisible();
    await input.fill(pairingCode);
    await playerPage.getByRole('button', { name: 'Pair screen' }).click();
    await expect(playerPage.locator('[data-sc-role="content-root"]')).toBeVisible({
      timeout: 15_000,
    });
    // No design assigned yet → placeholder text.
    await expect(playerPage.getByText('Waiting for content...')).toBeVisible();
  });

  test('assigning a design renders a stage with each element', async () => {
    // Seed the demo canvas onto our design so the player has something to
    // render. We pack the minimum fields the renderer needs.
    const canvasData = {
      version: 1,
      width: 1920,
      height: 1080,
      backgroundColor: '#0B0B10',
      canvasJSON: {
        version: '6.0.0',
        objects: [
          {
            type: 'rect',
            left: 0,
            top: 0,
            width: 1920,
            height: 200,
            scaleX: 1,
            scaleY: 1,
            angle: 0,
            fill: '#4F46E5',
            opacity: 1,
            originX: 'left',
            originY: 'top',
            data: { id: 'e2e-rect', layerName: 'Hero', elementType: 'rect', layerVisible: true, layerLocked: false },
          },
          {
            type: 'textbox',
            left: 120,
            top: 50,
            width: 1200,
            height: 100,
            scaleX: 1,
            scaleY: 1,
            angle: 0,
            fill: '#FFFFFF',
            opacity: 1,
            originX: 'left',
            originY: 'top',
            text: 'Hello Player',
            fontFamily: 'Inter, system-ui, sans-serif',
            fontSize: 72,
            fontWeight: '700',
            textAlign: 'left',
            lineHeight: 1.15,
            data: { id: 'e2e-text', layerName: 'Headline', elementType: 'text', layerVisible: true, layerLocked: false },
          },
        ],
      },
      layerConfig: [],
      animationConfig: {},
      animations: null,
      metadata: { lastModified: new Date().toISOString(), engineVersion: 'e2e' },
    };

    // Fetch current version for optimistic concurrency.
    const got = await api.get(`${API_BASE}/v1/designs/${designId}`, { headers: authHeaders(session) });
    const design = (await got.json()) as { data: { version: number } };

    const save = await api.put(`${API_BASE}/v1/designs/${designId}/canvas`, {
      headers: authHeaders(session),
      data: { canvasData, animationData: null, expectedVersion: design.data.version },
    });
    expect(save.ok(), `save canvas -> ${save.status()}`).toBeTruthy();

    const assign = await api.put(`${API_BASE}/v1/screens/${screenId}/design`, {
      headers: authHeaders(session),
      data: { designId },
    });
    expect(assign.ok(), `assign -> ${assign.status()}`).toBeTruthy();

    // Stage + both elements show up within 3s.
    await expect(playerPage.locator('.sc-stage')).toBeVisible({ timeout: 3_000 });
    await expect(playerPage.locator('[data-element-id="e2e-rect"]')).toBeVisible({ timeout: 3_000 });
    await expect(playerPage.locator('[data-element-id="e2e-text"]')).toBeVisible({ timeout: 3_000 });
    await expect(playerPage.locator('[data-element-id="e2e-text"]')).toHaveText('Hello Player');

    const fontSize = await playerPage.locator('[data-element-id="e2e-text"]').evaluate(
      (el) => window.getComputedStyle(el as HTMLElement).fontSize,
    );
    expect(fontSize).toBe('72px');
  });

  test('editing the assigned design reconciles in place on the player', async () => {
    const got = await api.get(`${API_BASE}/v1/designs/${designId}`, { headers: authHeaders(session) });
    const design = (await got.json()) as { data: { version: number; canvasData: unknown } };
    const canvasData = design.data.canvasData as {
      canvasJSON: { objects: Array<{ data?: { id?: string }; text?: string }> };
      metadata: Record<string, unknown>;
    };
    const text = canvasData.canvasJSON.objects.find((o) => o.data?.id === 'e2e-text');
    expect(text, 'text element missing in round-trip').toBeTruthy();
    (text as { text?: string }).text = 'Reconciled!';
    canvasData.metadata = { ...canvasData.metadata, lastModified: new Date().toISOString() };

    const save = await api.put(`${API_BASE}/v1/designs/${designId}/canvas`, {
      headers: authHeaders(session),
      data: {
        canvasData,
        animationData: null,
        expectedVersion: design.data.version,
      },
    });
    expect(save.ok(), `save canvas -> ${save.status()}`).toBeTruthy();

    // Reconcile should keep the same DOM node and simply patch textContent.
    await expect(playerPage.locator('[data-element-id="e2e-text"]')).toHaveText(
      'Reconciled!',
      { timeout: 3_000 },
    );
  });

  test('unassigning falls back to placeholder', async () => {
    const res = await api.put(`${API_BASE}/v1/screens/${screenId}/design`, {
      headers: authHeaders(session),
      data: { designId: null },
    });
    expect(res.ok()).toBeTruthy();
    await expect(playerPage.getByText('Waiting for content...')).toBeVisible({ timeout: 3_000 });
    await expect(playerPage.locator('.sc-stage')).toHaveCount(0);
  });
});
