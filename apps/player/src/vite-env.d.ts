/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL: string;
  readonly VITE_WS_URL: string;
  readonly VITE_APP_VERSION: string;
  readonly VITE_SENTRY_DSN?: string;
  /**
   * Public origin of the DASHBOARD (e.g. `https://vewport.com`). Its hostname
   * is named on the pairing screen so an installer at a TV knows where to go.
   * Optional — when absent it is derived from `VITE_API_URL` by dropping a
   * leading `api.` label (the deployment convention).
   */
  readonly VITE_PORTAL_URL?: string;
  /**
   * JSON-encoded `RTCIceServer[]` mirroring the api's `WEBRTC_ICE_SERVERS`.
   * Used by `LivePreviewReceiver` for the player-side WebRTC peer
   * connection. Optional — falls back to Google's public STUN.
   */
  readonly VITE_WEBRTC_ICE_SERVERS?: string;
  /**
   * Force-enable `debug`/`info` player logging in a production build for
   * a remote field diagnosis. `'1'` turns it on; absent/anything else
   * keeps prod quiet so a 24/7 screen's console buffer stays bounded.
   */
  readonly VITE_PLAYER_DEBUG?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
