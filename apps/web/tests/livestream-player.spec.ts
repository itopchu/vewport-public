import {
  test,
  expect,
  request,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Livestream — real paired-player end-to-end gate.
 *
 * Pairs a screen for real via the API (login → ensure screen →
 * pairing-code → /player/pair), seeds the player's slug-scoped
 * localStorage so the kiosk boots already-paired, then drives content
 * purely through the socket hot-path (API assign → content:updated) and
 * asserts the player's rendered DOM. This is the durable form of the
 * 2026-05-18 manual verification that the livestream vertical actually
 * renders on a real player.
 *
 * Phase 7 removed the per-screen `PUT /v1/screens/:id/livestream` (and
 * `/design`) endpoints. A full-screen livestream URL now reaches the player
 * through the surviving **emergency-override** endpoint
 * (`PUT /v1/screens/:id/emergency-override`, `{ url }`), which the resolver
 * emits at priority 0 as the very same `{ kind:'livestream', url }` payload
 * the player already renders — so the rendered-DOM contract below is
 * unchanged; only the assignment verb moved.
 *
 * Structural/behavioural contract only (element + src + teardown) — not
 * actual video decode, which depends on network + the runner Chromium's
 * native-HLS support (manually confirmed playing 1920x1080, readyState
 * 4, on 2026-05-18). Run against the running stack:
 *   API_BASE_URL=http://localhost:4400 PLAYER_BASE_URL=http://localhost:4402 \
 *     pnpm --filter @vewport/web test:e2e -- livestream-player
 */

const API_BASE = process.env['API_BASE_URL'] ?? 'http://localhost:4400';
const PLAYER_BASE = process.env['PLAYER_BASE_URL'] ?? 'http://localhost:4402';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'demo@vewport.local';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'DemoPass1234!';

const HLS_URL = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';
const YT_URL = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
const YT_EMBED =
  'https://www.youtube.com/embed/aqz-KE-bpKQ?autoplay=1&mute=1&playsinline=1&rel=0';

interface Session {
  token: string;
  orgId: string;
}

async function login(api: APIRequestContext): Promise<Session> {
  const res = await api.post(`${API_BASE}/v1/auth/login`, {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(res.ok(), `login -> ${res.status()}`).toBeTruthy();
  const body = (await res.json()) as {
    data: { accessToken: string; organizations: Array<{ id: string }> };
  };
  return {
    token: body.data.accessToken,
    orgId: body.data.organizations[0]!.id,
  };
}

function authHeaders(s: Session): Record<string, string> {
  return { Authorization: `Bearer ${s.token}`, 'X-Org-Id': s.orgId };
}

test.describe('Livestream — real paired player', () => {
  test.describe.configure({ mode: 'serial' });

  let api: APIRequestContext;
  let s: Session;
  let context: BrowserContext;
  let page: Page;
  let screenId: string;
  let slug: string;

  test.beforeAll(async ({ browser }) => {
    api = await request.newContext();
    s = await login(api);

    // Ensure a dedicated screen (reused by name across runs).
    const list = await (
      await api.get(`${API_BASE}/v1/screens`, { headers: authHeaders(s) })
    ).json();
    const rows = (list.data ?? list) as Array<{ id: string; name: string; slug: string }>;
    let screen = rows.find((r) => r.name === 'LS E2E Player');
    if (!screen) {
      const created = await (
        await api.post(`${API_BASE}/v1/screens`, {
          headers: authHeaders(s),
          data: { name: 'LS E2E Player' },
        })
      ).json();
      const cd = created.data ?? created;
      screen = cd.screen ?? cd;
    }
    screenId = screen!.id;
    slug = screen!.slug;

    // Pair as a player → real token + config.
    const codeRes = await (
      await api.post(`${API_BASE}/v1/screens/${screenId}/pairing-code`, {
        headers: authHeaders(s),
        data: {},
      })
    ).json();
    const code = (codeRes.data ?? codeRes).code as string;
    const pairRes = await (
      await api.post(`${API_BASE}/v1/player/pair`, { data: { code } })
    ).json();
    const pd = pairRes.data ?? pairRes;

    context = await browser.newContext();
    const seed = {
      slug,
      token: pd.token as string,
      screen: pd.screen as unknown,
      config: pd.config as unknown,
    };
    await context.addInitScript((sd) => {
      const p = `vewport.player.${sd.slug}.`;
      localStorage.setItem(p + 'token', sd.token);
      localStorage.setItem(p + 'screen', JSON.stringify(sd.screen));
      localStorage.setItem(p + 'config', JSON.stringify(sd.config));
    }, seed);
    page = await context.newPage();
  });

  test.afterAll(async () => {
    // Leave the screen clean — clear any emergency override.
    await api
      .put(`${API_BASE}/v1/screens/${screenId}/emergency-override`, {
        headers: authHeaders(s),
        data: { url: null },
      })
      .catch(() => undefined);
    await context?.close();
    await api?.dispose();
  });

  // Phase 7: a full-screen livestream URL is assigned via the
  // emergency-override endpoint. The resolver re-emits it at priority 0 as
  // the same `{ kind:'livestream', url }` content the player renders, and
  // `{ url: null }` clears it back to normal content.
  async function assignLivestream(url: string | null): Promise<void> {
    const r = await api.put(
      `${API_BASE}/v1/screens/${screenId}/emergency-override`,
      { headers: authHeaders(s), data: { url } },
    );
    expect(r.ok(), `assign livestream -> ${r.status()}`).toBeTruthy();
  }

  test('boots already-paired (no pairing UI, placeholder)', async () => {
    await page.goto(`${PLAYER_BASE}/${slug}`);
    // Not the pairing screen.
    await expect(page.locator('input[maxlength="6"]')).toHaveCount(0);
    const root = page.locator('[data-sc-role="content-root"]');
    await expect(root).toBeVisible();
    await expect(root).toContainText(/Waiting for content/i);
  });

  test('socket hot-path: HLS → livestream video element', async () => {
    await assignLivestream(HLS_URL);
    const video = page.locator(
      'video[data-renderer-type="livestream-hls"]',
    );
    await expect(video).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-sc-role="livestream"]')).toBeVisible();
  });

  test('socket hot-path: YouTube → sandboxed embed iframe', async () => {
    await assignLivestream(YT_URL);
    const iframe = page.locator(
      'iframe[data-renderer-type="livestream-embed"]',
    );
    await expect(iframe).toBeVisible({ timeout: 15_000 });
    await expect(iframe).toHaveAttribute('src', YT_EMBED);
    await expect(iframe).toHaveAttribute('allow', /autoplay/);
    // HLS video must have been torn down on the swap.
    await expect(
      page.locator('video[data-renderer-type="livestream-hls"]'),
    ).toHaveCount(0);
  });

  test('clearing the override tears the livestream down cleanly', async () => {
    // Phase 7 has no separate "switch to a design" verb; clearing the
    // priority-0 override is what ends the takeover. Asserts the same
    // teardown the old program-change leg checked: livestream gone, no
    // lingering embed iframe.
    await assignLivestream(null);
    await expect(
      page.locator('[data-sc-role="livestream"]'),
    ).toHaveCount(0, { timeout: 15_000 });
    await expect(
      page.locator('iframe[data-renderer-type="livestream-embed"]'),
    ).toHaveCount(0);
  });

  test('livestream returns after being cleared', async () => {
    await assignLivestream(HLS_URL);
    await expect(
      page.locator('video[data-renderer-type="livestream-hls"]'),
    ).toBeVisible({ timeout: 15_000 });
  });

  test('clearing the livestream returns to placeholder', async () => {
    await assignLivestream(null);
    await expect(
      page.locator('[data-sc-role="livestream"]'),
    ).toHaveCount(0, { timeout: 15_000 });
    await expect(
      page.locator('[data-sc-role="content-root"]'),
    ).toContainText(/Waiting for content/i);
  });
});
