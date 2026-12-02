import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { setAnimationEngineLogger } from '@vewport/animation-engine';
import { App } from './App';
import { initSentry } from './sentry';
import { logger } from './utils/logger';
import './styles.css';

// Sentry init is fire-and-forget — it lazy-imports @sentry/browser so
// the bundle stays small when VITE_SENTRY_DSN is unset.
initSentry();

// Route @vewport/animation-engine diagnostics through the player's leveled,
// Sentry-integrated logger instead of the engine's raw-console default — on a
// 24/7 kiosk an unbounded `console.warn` backlog is a memory leak, and these
// warnings (e.g. a clamped flash duration) should reach remote support.
setAnimationEngineLogger({
  warn: (message: string): void => logger.warn(message),
});

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root container not found');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD) {
  registerSW({
    immediate: true,
    onRegisteredSW(swUrl) {
      logger.info('[sc-player] service worker registered:', swUrl);
    },
    onRegisterError(error: unknown) {
      logger.error('[sc-player] service worker registration failed:', error);
    },
  });
}
