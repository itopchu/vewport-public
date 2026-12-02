/**
 * Session 8.1 Track A — vitest-only stub for `hls.js`.
 *
 * The web app does NOT depend on hls.js directly (the renderer
 * package owns the actual dependency). For tests, vite's static
 * resolver runs before `vi.mock('hls.js', …)` kicks in — so it
 * fails to resolve the dynamic import in
 * `apps/web/src/app/(dashboard)/recordings/[id]/page.tsx`.
 *
 * `vitest.config.ts` aliases `hls.js` → this file so the static
 * resolution succeeds with a no-op constructor. Tests override the
 * resolved module via `vi.mock('hls.js', …)`; the production build
 * uses Webpack's resolution (which finds the real package via the
 * workspace's hoisted `node_modules`).
 */
class HlsStub {
  static isSupported(): boolean {
    return false;
  }
  loadSource(_url: string): void {
    void _url;
  }
  attachMedia(_el: HTMLVideoElement): void {
    void _el;
  }
  destroy(): void {
    /* no-op */
  }
}

export default HlsStub;
