import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
} from '@playwright/test';
import { getRecordingFixture } from './helpers/recording-fixture';

/**
 * Phase 8.1 Track C — live-stack E2E for the Phase 8.0 recording features:
 * thumbnails on the dashboard list and tokenized public share URLs.
 *
 * The four cases in this file mirror the skip-by-default precedent set
 * in `pair-flow.spec.ts` and the live-stack block at the bottom of
 * `animations.spec.ts` (Session 6.5 Track C). They are NOT run unless
 * `SC_LIVE_STACK=1` is set — the wrapper script `scripts/smoke-recordings-e2e.sh`
 * supplies the flag after confirming the stack is reachable.
 *
 * Stack assumed up (operator-launched, NOT spun by Playwright):
 *   - docker compose up   (postgres / redis / minio)
 *   - pnpm --filter @vewport/api dev      (port 4400 host / 4000 internal)
 *   - pnpm --filter @vewport/web dev      (port 4401 host / 3000 internal)
 *
 * The default base URLs match the Phase 8 host port mapping (4400/4401)
 * but every test honours `API_BASE_URL` / `WEB_BASE_URL` for operators
 * who keep the legacy 4000/3000 layout from earlier phases.
 *
 * Cases:
 *   1. Thumbnail appears on the recordings list within 30s of finalize.
 *   2. Tokenized share URL renders the public viewer in a fresh context.
 *   3. Revoking a token flips the public viewer to 404.
 *   4. Token list is org-scoped (cross-org cannot read).
 *
 * Each case is independent: it provisions its own recording + token in
 * `beforeEach` and tears them down in `afterEach`. Re-runs are
 * deterministic; if a previous run aborted mid-case, the leftover row
 * is filtered out by name + best-effort deleted before the next run.
 */

const API_BASE = (
  process.env['API_BASE_URL'] ?? 'http://localhost:4400'
).replace(/\/$/, '');
const WEB_BASE = (
  process.env['WEB_BASE_URL'] ?? 'http://localhost:4401'
).replace(/\/$/, '');
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';

const RECORDING_NAME_PREFIX = 'E2E-8.1C';
const THUMBNAIL_POLL_TIMEOUT_MS = 30_000;
const THUMBNAIL_POLL_INTERVAL_MS = 1_000;

interface LoginData {
  user: { id: string };
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
  organizations: Array<{ id: string; name: string; role: string }>;
}

interface AdminSession extends LoginData {
  orgId: string;
}

interface PendingRecordingResponse {
  id: string;
  presignedUploadUrl: string;
  storageKey: string;
}

interface PreviewRecordingRow {
  id: string;
  name: string;
  status: 'pending' | 'uploading' | 'ready' | 'failed';
}

interface CreateShareTokenResponseShape {
  id: string;
  token: string;
  url: string;
  expiresAt: string;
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

function authHeaders(
  session: AdminSession,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: 'Bearer ' + session.accessToken,
    'X-Org-Id': session.orgId,
    ...extra,
  };
}

/**
 * Mint a fresh org by registering a new email; returns a session whose
 * `orgId` is guaranteed not to overlap with the primary admin's org.
 * Used by the cross-org isolation case.
 */
async function registerSecondaryOrg(
  api: APIRequestContext,
): Promise<AdminSession> {
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const email = 'e2e-81c-second-' + stamp + '@vewport.local';
  const password = 'TestSeed1234!Pw';
  const res = await api.post(API_BASE + '/v1/auth/register', {
    data: {
      email,
      password,
      firstName: 'E2E',
      lastName: 'Second',
      orgName: 'E2E Org ' + stamp,
    },
  });
  expect(
    res.ok(),
    'POST /v1/auth/register -> ' + String(res.status()),
  ).toBeTruthy();
  const body = (await res.json()) as { data: LoginData };
  const orgId = body.data.organizations[0]?.id;
  expect(orgId, 'register response missing organizations[0].id').toBeTruthy();
  return { ...body.data, orgId: orgId as string };
}

/**
 * Create a `ready` recording end-to-end:
 *   1. POST /v1/preview-recordings to mint the row + presigned PUT URL.
 *   2. PUT the bytes to MinIO via the presigned URL.
 *   3. POST /v1/preview-recordings/:id/finalize.
 *
 * Returns the recording id.
 */
async function createReadyRecording(
  api: APIRequestContext,
  session: AdminSession,
  webm: Buffer,
  name: string,
): Promise<string> {
  const created = await api.post(API_BASE + '/v1/preview-recordings', {
    headers: authHeaders(session, { 'Content-Type': 'application/json' }),
    data: {
      name,
      targetScreenIds: [],
      startedAt: new Date().toISOString(),
    },
  });
  expect(
    created.ok(),
    'POST /v1/preview-recordings -> ' + String(created.status()),
  ).toBeTruthy();
  const createdBody = (await created.json()) as {
    data: PendingRecordingResponse;
  };
  const recordingId = createdBody.data.id;
  const presignedUrl = createdBody.data.presignedUploadUrl;

  const put = await api.fetch(presignedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'video/webm' },
    data: webm,
  });
  expect(
    put.ok(),
    'PUT presignedUploadUrl -> ' + String(put.status()),
  ).toBeTruthy();

  const finalized = await api.post(
    API_BASE + '/v1/preview-recordings/' + recordingId + '/finalize',
    {
      headers: authHeaders(session, { 'Content-Type': 'application/json' }),
      data: {
        sizeBytes: webm.byteLength,
        durationMs: 1200,
        mimeType: 'video/webm',
      },
    },
  );
  expect(
    finalized.ok(),
    'POST /finalize -> ' + String(finalized.status()),
  ).toBeTruthy();
  return recordingId;
}

/** Best-effort cleanup — never throws. */
async function deleteRecordingSafe(
  api: APIRequestContext,
  session: AdminSession,
  recordingId: string,
): Promise<void> {
  try {
    await api.delete(
      API_BASE + '/v1/preview-recordings/' + recordingId,
      { headers: authHeaders(session) },
    );
  } catch {
    // ignored — afterEach must never fail the run for cleanup hiccups
  }
}

/** Best-effort revoke — never throws. */
async function revokeShareTokenSafe(
  api: APIRequestContext,
  session: AdminSession,
  tokenId: string,
): Promise<void> {
  try {
    await api.delete(
      API_BASE + '/v1/preview-recordings/share-tokens/' + tokenId,
      { headers: authHeaders(session) },
    );
  } catch {
    // ignored
  }
}

/**
 * Walk the recordings list and delete anything left over with the
 * shared `RECORDING_NAME_PREFIX`. Defensive — only used at suite start.
 */
async function purgeStaleRecordings(
  api: APIRequestContext,
  session: AdminSession,
): Promise<void> {
  try {
    const res = await api.get(
      API_BASE + '/v1/preview-recordings?page=1&pageSize=100',
      { headers: authHeaders(session) },
    );
    if (!res.ok()) return;
    const body = (await res.json()) as { data: PreviewRecordingRow[] };
    for (const row of body.data) {
      if (row.name.startsWith(RECORDING_NAME_PREFIX)) {
        await deleteRecordingSafe(api, session, row.id);
      }
    }
  } catch {
    // ignored
  }
}

/** Hydrate the web app's auth store so the dashboard is reachable. */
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

/** Build a recording display name unique to this case + run. */
function uniqueName(label: string): string {
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 6);
  return RECORDING_NAME_PREFIX + ' ' + label + ' ' + stamp;
}

test.describe('Recordings — thumbnails + share tokens (live stack only)', () => {
  test.skip(
    process.env['SC_LIVE_STACK'] !== '1',
    'requires live stack — run via scripts/smoke-recordings-e2e.sh or set SC_LIVE_STACK=1',
  );

  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let session: AdminSession;
  let webm: Buffer;

  test.beforeAll(async () => {
    api = await request.newContext();
    session = await adminLogin(api);
    webm = await getRecordingFixture();
    await purgeStaleRecordings(api, session);
  });

  test.afterAll(async () => {
    if (session) {
      await purgeStaleRecordings(api, session).catch(() => undefined);
    }
    await api?.dispose();
  });

  test('1. thumbnail appears on the recordings list within 30s of finalize', async ({
    browser,
  }) => {
    const name = uniqueName('thumb');
    const recordingId = await createReadyRecording(api, session, webm, name);

    try {
      const ctx = await browser.newContext({ baseURL: WEB_BASE });
      await seedWebAuth(ctx, session);
      const page = await ctx.newPage();

      try {
        await page.goto('/recordings');

        // Wait for the row by stable test id (one per row).
        const row = page.locator(
          '[data-testid="recording-row-' + recordingId + '"]',
        );
        await expect(row).toBeVisible({ timeout: 15_000 });

        // Poll the thumbnail cell until the worker-extracted JPEG
        // resolves into a real <img src=...>. The fallback is a
        // <Video /> Lucide icon (no <img>) so checking for the <img>
        // child uniquely identifies the loaded state.
        const thumbCell = row.locator(
          '[data-testid="recording-thumb-' + recordingId + '"]',
        );
        const thumbImg = thumbCell.locator('img');

        await expect
          .poll(
            async () => {
              const count = await thumbImg.count();
              if (count === 0) return false;
              const w = await thumbImg.first().evaluate(
                (el: Element) => (el as HTMLImageElement).naturalWidth ?? 0,
              );
              return w > 0;
            },
            {
              timeout: THUMBNAIL_POLL_TIMEOUT_MS,
              intervals: [
                THUMBNAIL_POLL_INTERVAL_MS,
                THUMBNAIL_POLL_INTERVAL_MS,
                THUMBNAIL_POLL_INTERVAL_MS,
              ],
              message:
                'thumbnail <img> with naturalWidth > 0 did not appear within 30s of finalize',
            },
          )
          .toBe(true);
      } finally {
        await ctx.close();
      }
    } finally {
      await deleteRecordingSafe(api, session, recordingId);
    }
  });

  test('2. tokenized share URL renders the public viewer with no dashboard chrome', async ({
    browser,
  }) => {
    const name = uniqueName('share');
    const recordingId = await createReadyRecording(api, session, webm, name);
    let tokenId: string | null = null;

    try {
      const tokenRes = await api.post(
        API_BASE +
          '/v1/preview-recordings/' +
          recordingId +
          '/share-tokens',
        {
          headers: authHeaders(session, { 'Content-Type': 'application/json' }),
          data: {},
        },
      );
      expect(
        tokenRes.ok(),
        'POST /share-tokens -> ' + String(tokenRes.status()),
      ).toBeTruthy();
      const tokenBody = (await tokenRes.json()) as {
        data: CreateShareTokenResponseShape;
      };
      tokenId = tokenBody.data.id;
      const token = tokenBody.data.token;

      // Fresh context — no auth cookies / localStorage. Mirrors
      // "open this in incognito".
      const anonCtx = await browser.newContext({ baseURL: WEB_BASE });
      const anonPage = await anonCtx.newPage();

      try {
        await anonPage.goto('/share/' + token);

        const video = anonPage.locator('[data-testid="public-share-video"]');
        await expect(video).toBeVisible({ timeout: 15_000 });
        const src = await video.getAttribute('src');
        expect(src, 'video missing src').toBeTruthy();

        // HEAD the presigned URL to confirm the playback URL resolves.
        const head = await api.fetch(src as string, { method: 'HEAD' });
        expect(
          head.ok(),
          'HEAD presigned playback URL -> ' + String(head.status()),
        ).toBeTruthy();

        // No dashboard chrome — the (dashboard) layout's sidebar test
        // ids must NOT appear on the public viewer.
        const sidebar = anonPage.locator(
          '[data-testid="dashboard-sidebar"]',
        );
        await expect(sidebar).toHaveCount(0);

        // The recording name should be rendered prominently.
        const nameNode = anonPage.locator(
          '[data-testid="public-share-name"]',
        );
        await expect(nameNode).toHaveText(name);
      } finally {
        await anonCtx.close();
      }
    } finally {
      if (tokenId) {
        await revokeShareTokenSafe(api, session, tokenId);
      }
      await deleteRecordingSafe(api, session, recordingId);
    }
  });

  test('3. revoking a token flips the public viewer to 404', async ({
    browser,
  }) => {
    const name = uniqueName('revoke');
    const recordingId = await createReadyRecording(api, session, webm, name);
    let tokenId: string | null = null;

    try {
      const tokenRes = await api.post(
        API_BASE +
          '/v1/preview-recordings/' +
          recordingId +
          '/share-tokens',
        {
          headers: authHeaders(session, { 'Content-Type': 'application/json' }),
          data: {},
        },
      );
      expect(tokenRes.ok()).toBeTruthy();
      const tokenBody = (await tokenRes.json()) as {
        data: CreateShareTokenResponseShape;
      };
      tokenId = tokenBody.data.id;
      const token = tokenBody.data.token;

      const anonCtx = await browser.newContext({ baseURL: WEB_BASE });
      const anonPage = await anonCtx.newPage();

      try {
        // Sanity: pre-revoke the page renders the viewer.
        await anonPage.goto('/share/' + token);
        await expect(
          anonPage.locator('[data-testid="public-share-video"]'),
        ).toBeVisible({ timeout: 15_000 });

        // Revoke via the same JWT-gated endpoint the dashboard uses.
        const revoked = await api.delete(
          API_BASE + '/v1/preview-recordings/share-tokens/' + tokenId,
          { headers: authHeaders(session) },
        );
        expect(
          revoked.ok() || revoked.status() === 204,
          'DELETE /share-tokens/:tokenId -> ' + String(revoked.status()),
        ).toBeTruthy();
        // Mark cleared so afterEach doesn't double-revoke.
        tokenId = null;

        // Refresh the anon viewer; the api now returns 404, so the page
        // must render the "Share link unavailable" error state. The
        // share page (apps/web/src/app/share/[token]/page.tsx) keys the
        // error UI off `query.isError || !query.data` and exposes a
        // stable `data-testid="public-share-error"`.
        await anonPage.reload();
        const errorState = anonPage.locator(
          '[data-testid="public-share-error"]',
        );
        await expect(errorState).toBeVisible({ timeout: 15_000 });

        // Belt-and-braces: the viewer state must NOT render.
        await expect(
          anonPage.locator('[data-testid="public-share-video"]'),
        ).toHaveCount(0);

        // And the api itself returns 404 directly — independent
        // confirmation that doesn't depend on the page render.
        const apiRes = await api.get(
          API_BASE + '/v1/preview-recordings/share/' + token,
        );
        expect(apiRes.status()).toBe(404);
      } finally {
        await anonCtx.close();
      }
    } finally {
      if (tokenId) {
        await revokeShareTokenSafe(api, session, tokenId);
      }
      await deleteRecordingSafe(api, session, recordingId);
    }
  });

  test('4. share-token list is org-scoped (cross-org cannot read)', async () => {
    const name = uniqueName('crossorg');
    const recordingId = await createReadyRecording(api, session, webm, name);
    let tokenId: string | null = null;
    let secondary: AdminSession | null = null;

    try {
      // Owner-of-org-1 mints a token.
      const tokenRes = await api.post(
        API_BASE +
          '/v1/preview-recordings/' +
          recordingId +
          '/share-tokens',
        {
          headers: authHeaders(session, { 'Content-Type': 'application/json' }),
          data: {},
        },
      );
      expect(tokenRes.ok()).toBeTruthy();
      const tokenBody = (await tokenRes.json()) as {
        data: CreateShareTokenResponseShape;
      };
      tokenId = tokenBody.data.id;

      // Owner-of-org-2 (fresh registration → fresh org).
      secondary = await registerSecondaryOrg(api);

      // GET /v1/preview-recordings/:id/share-tokens with org-2's
      // session must NOT enumerate org-1's recording. The service
      // rejects the recording lookup first, so the response is 404.
      const listAttempt = await api.get(
        API_BASE +
          '/v1/preview-recordings/' +
          recordingId +
          '/share-tokens',
        { headers: authHeaders(secondary) },
      );
      expect(
        [403, 404].includes(listAttempt.status()),
        'cross-org GET /share-tokens -> ' +
          String(listAttempt.status()) +
          ' (expected 404 or 403)',
      ).toBeTruthy();

      // Belt-and-braces: org-2 also cannot fetch the underlying
      // recording row, which proves the tenant boundary is intact.
      const recAttempt = await api.get(
        API_BASE + '/v1/preview-recordings/' + recordingId,
        { headers: authHeaders(secondary) },
      );
      expect(
        [403, 404].includes(recAttempt.status()),
        'cross-org GET /preview-recordings/:id -> ' +
          String(recAttempt.status()),
      ).toBeTruthy();
    } finally {
      if (tokenId) {
        await revokeShareTokenSafe(api, session, tokenId);
      }
      await deleteRecordingSafe(api, session, recordingId);
      // No teardown for the secondary org — the api doesn't expose a
      // self-delete endpoint, so the row stays in the dev DB. The
      // unique email + orgName stamp keeps re-runs collision-free.
    }
  });
});
