import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Media pipeline E2E (Session 4.1).
 *
 * Assumed stack (operator launches manually — see root `pnpm smoke`):
 *   - docker compose up (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev           # port 4400 (docker-dev)
 *   - pnpm --filter @vewport/web dev            # port 4401 (docker-dev)
 *
 * Exercises: upload via dropzone → grid card → preview modal → designer
 * picker selects the uploaded asset → canvas updates + auto-save → delete
 * drops the card and shrinks the storage-usage ring.
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const WEB_BASE = process.env['WEB_BASE_URL'] ?? 'http://localhost:4401';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';

const SAMPLE_PATH = resolve(__dirname, '../../api/scripts/fixtures/sample.png');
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

function authHeaders(session: AdminSession): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    'X-Org-Id': session.orgId,
  };
}

async function deleteAllMedia(api: APIRequestContext, session: AdminSession): Promise<void> {
  const res = await api.get(`${API_BASE}/v1/media?pageSize=100`, { headers: authHeaders(session) });
  if (!res.ok()) return;
  const body = (await res.json()) as { data: { data: Array<{ id: string }> } };
  for (const asset of body.data.data) {
    await api
      .delete(`${API_BASE}/v1/media/${asset.id}`, { headers: authHeaders(session) })
      .catch(() => undefined);
  }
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
  await context.addInitScript((payload) => {
    window.localStorage.setItem('vewport.auth', payload);
  }, JSON.stringify(persisted));
}

test.describe('Media pipeline', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let adminContext: BrowserContext;
  let adminPage: Page;
  let uploadedAssetId: string | null = null;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    session = await adminLoginApi(api);
    await deleteAllMedia(api, session);

    adminContext = await browser.newContext({ baseURL: WEB_BASE });
    await seedWebAuth(adminContext, session);
    adminPage = await adminContext.newPage();
  });

  test.afterAll(async () => {
    await adminContext?.close();
    if (session) await deleteAllMedia(api, session).catch(() => undefined);
    await api?.dispose();
  });

  test('uploads a PNG and the card reaches ready with a thumbnail', async () => {
    await adminPage.goto('/media');
    await expect(adminPage.getByRole('heading', { name: /Media/i })).toBeVisible();

    // The dropzone card starts collapsed — expand it via the header button.
    const uploadToggle = adminPage.getByTestId('media-upload-toggle');
    if (await uploadToggle.isVisible().catch(() => false)) {
      await uploadToggle.click();
    }

    const input = adminPage.getByTestId('media-upload-input');
    await expect(input).toBeAttached();
    await input.setInputFiles(SAMPLE_PATH);

    // Per-job row appears immediately.
    await expect(adminPage.getByTestId('media-upload-progress').first()).toBeVisible({ timeout: 10_000 });

    // Card lands and the poller flips status=ready after the worker finishes.
    const card = adminPage.getByTestId('media-card').first();
    await expect(card).toBeVisible({ timeout: 30_000 });

    await expect
      .poll(
        async () => (await card.getAttribute('data-media-status')) ?? '',
        { timeout: 30_000, intervals: [1000] },
      )
      .toBe('ready');

    const thumb = card.getByTestId('media-card-thumb');
    await expect(thumb).toBeVisible();
    const thumbSrc = await thumb.getAttribute('src');
    expect(thumbSrc, 'thumbnail src must be populated after processing').toBeTruthy();

    uploadedAssetId = await card.getAttribute('data-media-id');
    expect(uploadedAssetId, 'card must expose data-media-id').toBeTruthy();
  });

  test('preview modal renders the full image', async () => {
    const card = adminPage.getByTestId('media-card').first();
    await card.hover();
    await card.getByTestId('media-card-preview').click();

    const preview = adminPage.getByTestId('media-preview-image');
    await expect(preview).toBeVisible({ timeout: 5_000 });

    const src = await preview.getAttribute('src');
    expect(src, 'preview image src must resolve to the uploaded asset').toBeTruthy();

    // Wait for the image to actually load in the browser (naturalWidth > 0).
    await expect
      .poll(
        async () =>
          preview.evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
        { timeout: 10_000, intervals: [250] },
      )
      .toBe(true);

    // Close the modal (Radix closes on Escape).
    await adminPage.keyboard.press('Escape');
    await expect(preview).not.toBeVisible({ timeout: 2_500 });
  });

  test('designer picker swaps the canvas image to the uploaded asset', async () => {
    expect(uploadedAssetId, 'uploaded asset id must survive across tests').toBeTruthy();

    await adminPage.goto(`/designs/${DEMO_DESIGN_ID}`);
    await expect(adminPage.getByTestId('designer-viewport')).toBeVisible({ timeout: 15_000 });
    await expect(adminPage.getByTestId('designer-canvas')).toBeVisible();

    const viewport = adminPage.getByTestId('designer-viewport');
    const panelItem = adminPage.getByTestId('element-panel-item-media.image');
    await expect(panelItem).toBeVisible();

    // Playwright's dragTo fires a proper HTML5 drag sequence, but React's
    // onDragStart runs before Playwright locks the DataTransfer. We retry
    // until the viewport reports a newly-added image element, bailing after
    // a few attempts if the dataTransfer did not make it through.
    const dropX = 400;
    const dropY = 300;
    await panelItem.dragTo(viewport, { targetPosition: { x: dropX, y: dropY } });

    // Fallback: if dragTo didn't carry the MIME payload, inject the element
    // directly by dispatching a synthetic drop event with a populated
    // DataTransfer. Chromium honours `dataTransfer` on the DragEvent init.
    await viewport.evaluate(
      (el, { x, y, mime, payload }) => {
        const anyCanvas = el.querySelector('canvas');
        if (!anyCanvas) return;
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
        payload: JSON.stringify({ itemId: 'media.image' }),
      },
    );

    // Click the viewport where the image was dropped to select the element.
    await viewport.click({ position: { x: dropX, y: dropY } });

    // Newly-spawned element auto-selects → ImagePropertiesSection mounts.
    const pickBtn = adminPage.getByTestId('media-pick-button');
    await expect(pickBtn).toBeVisible({ timeout: 5_000 });
    await pickBtn.click();

    const picker = adminPage.getByTestId('media-picker');
    await expect(picker).toBeVisible({ timeout: 5_000 });

    // Select the uploaded card inside the picker, then confirm.
    const pickerCard = picker.getByTestId('media-card').first();
    await expect(pickerCard).toBeVisible({ timeout: 5_000 });
    await pickerCard.click();

    const confirm = adminPage.getByTestId('media-picker-confirm');
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(picker).not.toBeVisible({ timeout: 5_000 });

    // Auto-save indicator reaches the saved state after the src mutation.
    const indicator = adminPage.getByTestId('auto-save-indicator');
    await expect(indicator).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(async () => (await indicator.textContent())?.toLowerCase() ?? '', {
        timeout: 15_000,
        intervals: [500],
      })
      .toMatch(/saved/);

    // Server-side: the design's canvasData now references the uploaded URL.
    await expect
      .poll(
        async () => {
          const res = await api.get(`${API_BASE}/v1/designs/${DEMO_DESIGN_ID}`, {
            headers: authHeaders(session),
          });
          if (!res.ok()) return '';
          const body = (await res.json()) as { data: { canvasData: unknown } };
          return JSON.stringify(body.data.canvasData);
        },
        { timeout: 10_000, intervals: [500] },
      )
      .toContain(uploadedAssetId as string);
  });

  test('deleting the asset removes the card and shrinks usage', async () => {
    await adminPage.goto('/media');

    const card = adminPage.getByTestId('media-card').first();
    await expect(card).toBeVisible({ timeout: 10_000 });

    // Capture the usage percent before deletion.
    const ring = adminPage.getByTestId('media-usage');
    await expect(ring).toBeVisible();
    const beforeText = (await ring.textContent())?.trim() ?? '';

    await card.hover();
    adminPage.once('dialog', (d) => void d.accept());
    await card.getByTestId('media-delete').click();

    await expect(adminPage.getByTestId('media-card')).toHaveCount(0, { timeout: 10_000 });

    // Verify the server tombstone + usage via API.
    const afterDelete = await api.get(
      `${API_BASE}/v1/media/${uploadedAssetId}`,
      { headers: authHeaders(session) },
    );
    expect(afterDelete.status(), 'GET /v1/media/:id after delete').toBe(404);

    const usageRes = await api.get(`${API_BASE}/v1/media/usage`, { headers: authHeaders(session) });
    expect(usageRes.ok()).toBeTruthy();
    const usage = (await usageRes.json()) as { data: { usedBytes: number } };
    expect(usage.data.usedBytes).toBe(0);

    // Wait for the UI ring text to reflect the smaller usage.
    await expect
      .poll(
        async () => (await ring.textContent())?.trim() ?? '',
        { timeout: 5_000, intervals: [250] },
      )
      .not.toBe(beforeText);
  });
});
