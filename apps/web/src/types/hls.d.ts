/**
 * Session 8.1 Track A — minimal ambient module declaration for the
 * dynamic `import('hls.js')` used in
 * `apps/web/src/app/(dashboard)/recordings/[id]/page.tsx#mountHlsSource()`.
 *
 * The library is lazy-loaded only when the recordings detail page
 * actually has an HLS manifest URL to play back, so we deliberately
 * AVOID adding `hls.js` to the web package's `dependencies` (which
 * would force a top-level eager bundle on every page). Instead we
 * declare the surface we use here so TypeScript compiles cleanly
 * against the dynamic import.
 *
 * The renderer package (`packages/renderer`) DOES depend on hls.js
 * directly and supplies the actual runtime — Webpack hoists the
 * shared chunk into a single async bundle that both the renderer
 * (signage screens) and the web dashboard share.
 */
declare module 'hls.js' {
  /**
   * `hls.js` ships a default export — the `Hls` constructor. We only
   * type the methods our shim calls; the full upstream surface is
   * orders of magnitude larger and irrelevant here.
   */
  export default class Hls {
    static isSupported(): boolean;
    constructor();
    loadSource(url: string): void;
    attachMedia(element: HTMLVideoElement): void;
    destroy(): void;
  }
}
