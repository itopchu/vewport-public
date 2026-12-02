import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  KioskEventAck,
  PlayerConfig,
  ScreenInputEnvelope,
} from '@vewport/shared-types';
import { PlayerEngine, type PlayerStatus } from '../engine';
import { KioskOverlay } from './KioskOverlay';
import {
  ApiError,
  describeError,
  fetchConfig,
  fetchTileConfig,
  postDiagnostic,
  verifyDisconnectPin,
} from '../utils/api';
import {
  clearAllPlayerState,
  getStoredConfig,
  getStoredScreen,
  setStoredConfig,
} from '../utils/storage';
import { isTileConfig } from '../utils/deviceKind';
import { DebugOverlay } from './DebugOverlay';
import { PlaceholderCard } from './PlaceholderCard';
import { StatusPill } from './StatusPill';
import { FullscreenToggle } from './FullscreenToggle';
import { DisconnectButton } from './DisconnectButton';
import { ONLINE_STATUS_MS } from '../utils/constants';
import { pushDiagnosticsSpool } from '../utils/diagnostics-spool';
import { logger } from '../utils/logger';
import { ScreenDiagnosticKind } from '@vewport/shared-types';

interface PlayerViewProps {
  token: string;
  onUnpair: () => void;
}

/**
 * Cold-boot config retry schedule (mode 9). The boot screen tells the viewer
 * the screen is retrying automatically, so it has to actually be true: without
 * a retry the mount-time fetch ran exactly ONCE and a screen that booted during
 * a two-minute outage sat on a dead boot screen until someone power-cycled it.
 * Backs off 2s → 4s → 8s → … capped at 30s so a long outage costs the API one
 * request per screen per 30s.
 */
const CONFIG_RETRY_BASE_MS = 2_000;
const CONFIG_RETRY_MAX_MS = 30_000;

/**
 * Record a cold-boot config failure for the dashboard WITHOUT painting it.
 * The engine (and its DiagnosticsReporter) does not exist yet at this point —
 * there is no config to build one from — so this posts through the same
 * endpoint directly and, when that POST also fails, hands the report to the
 * SAME offline spool the reporter uses, so the engine flushes it on its first
 * connection. Best-effort by construction: a boot screen must never throw.
 */
function reportBootConfigFailure(screenId: string, rawMessage: string): void {
  const report = {
    kind: ScreenDiagnosticKind.NETWORK,
    message: 'Cold-boot config fetch failed: ' + rawMessage,
    ts: new Date().toISOString(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    recovered: false,
  };
  void postDiagnostic(screenId, report).catch(() => {
    try {
      pushDiagnosticsSpool(report);
    } catch {
      // localStorage blocked — nothing more we can do from the boot screen.
    }
  });
}

function statusColor(status: PlayerStatus): string {
  switch (status) {
    case 'connected':
      return '#10b981';
    case 'connecting':
    case 'reconnecting':
      return '#f59e0b';
    case 'disconnected':
      return '#ef4444';
    default:
      return '#6b7280';
  }
}

export function PlayerView({ token, onUnpair }: PlayerViewProps): JSX.Element {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PlayerEngine | null>(null);
  const configRevisionRef = useRef(0);

  const [config, setConfig] = useState<PlayerConfig | null>(() => getStoredConfig());
  const [configLoading, setConfigLoading] = useState<boolean>(() => getStoredConfig() === null);
  /**
   * TRUE once a cold-boot config fetch has failed at least once. Deliberately
   * a boolean, not the error text: the raw message ("Failed to fetch") is a
   * technical string and this component PAINTS its state — the text itself
   * goes to the logger + the diagnostics endpoint instead.
   */
  const [configFailed, setConfigFailed] = useState<boolean>(false);
  const [status, setStatus] = useState<PlayerStatus>('connecting');
  const [isOffline, setIsOffline] = useState<boolean>(false);
  // The green "Online" pill is a brief (re)connect confirmation only.
  const [onlinePillVisible, setOnlinePillVisible] = useState<boolean>(false);

  // Refresh config from server on mount, RETRYING with backoff while the
  // device has no config at all (mode 9). A screen that boots during an outage
  // used to make exactly one attempt and then sit on a dead boot screen
  // forever; it now recovers on its own the moment the network returns.
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    let retryTimer: number | null = null;
    let attempt = 0;

    function scheduleRetry(): void {
      // Only retry while we have NOTHING to render. With a cached config the
      // engine owns every later refresh (socket push, 6h URL rotation,
      // reconnect re-hydrate) — a second retry loop here would duplicate it.
      if (cancelled || getStoredConfig() !== null) return;
      const delayMs = Math.min(
        CONFIG_RETRY_MAX_MS,
        CONFIG_RETRY_BASE_MS * 2 ** Math.min(attempt, 5),
      );
      attempt += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        void refresh();
      }, delayMs);
    }

    async function refresh(): Promise<void> {
      if (cancelled) return;
      const revision = configRevisionRef.current;
      try {
        // A device paired as a wall TILE authenticates only on the tile
        // endpoints, so its mount-time config refresh must hit
        // `/player/tile/config` — the screen `/player/config` route would 401 a
        // tile token. The discriminant is the stored config's
        // `screen.deviceKind` (persisted from the pair bundle). A normal screen
        // (or the brief pre-config window) keeps calling `fetchConfig`.
        const stored = getStoredConfig();
        const fresh =
          stored !== null && isTileConfig(stored)
            ? await fetchTileConfig(controller.signal)
            : await fetchConfig(controller.signal);
        if (cancelled || revision !== configRevisionRef.current) return;
        setStoredConfig(fresh);
        setConfig(fresh);
        setConfigFailed(false);
      } catch (error: unknown) {
        if (cancelled) return;
        if (error instanceof Error && error.name === 'AbortError') {
          return; // unmount — not a failure
        }
        if (error instanceof ApiError && error.status === 401) {
          // Token is dead (screen deleted / rotated) — not a retryable blip.
          clearAllPlayerState();
          onUnpair();
          return;
        }
        // DIAGNOSTICS ONLY. The raw text is never painted: in Chromium a
        // failed fetch reads "Failed to fetch", which is a technical string in
        // a shop window. Log it, file it, and show the calm boot state below.
        const raw = describeError(error);
        logger.error('[sc-player] config fetch failed: ' + raw);
        const storedScreen = getStoredScreen();
        if (storedScreen && getStoredConfig() === null) {
          reportBootConfigFailure(storedScreen.id, raw);
        }
        setConfigFailed(true);
        scheduleRetry();
      } finally {
        if (!cancelled) {
          setConfigLoading(false);
        }
      }
    }

    void refresh();

    return () => {
      cancelled = true;
      controller.abort();
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
    };
  }, [onUnpair]);

  // Instantiate the engine ONCE, then let it own every later config update.
  //
  // CRITICAL: this effect is keyed on `configReady` (does a config exist yet),
  // NOT on the `config` object. Keying on `config` tore the engine down and
  // rebuilt it on EVERY config change: the engine's own cold-connect hydrate,
  // reconnect, 6h url-refresh, and each `config:updated` all emit
  // `configUpdated` → `setConfig` → this effect's cleanup (`engine.stop()`
  // wipes the DOM) + re-create (`engine.start()` repaints from scratch). That
  // full teardown+rebuild on every fetch WAS the startup/refresh "flash", and
  // it bypassed the in-engine content dedup (a freshly recreated engine has no
  // last-signature, so it always re-renders). The engine already applies
  // config updates internally and skips unchanged ones, so React must create
  // it once and only recreate it when the screen TOKEN changes.
  const configReady = config !== null;
  useEffect(() => {
    if (!config) return;
    const mount = mountRef.current;
    if (!mount) return;

    const engine = new PlayerEngine({ token, config, mount });
    engineRef.current = engine;

    const offStatus = engine.on('status', (next: PlayerStatus) => {
      setStatus(next);
    });
    const offOffline = engine.on('offline', (offline: boolean) => {
      setIsOffline(offline);
    });
    const offConfigUpdated = engine.on('configUpdated', (next) => {
      configRevisionRef.current += 1;
      setStoredConfig(next);
      setConfig(next);
    });
    const offCommand = engine.on('command', () => {
      // Engine handles commands visually; nothing to do in React layer.
    });
    // Server kicked us — admin unlocked the screen or rotated its token.
    // Wipe local state immediately so the next render mounts the pairing
    // input rather than spinning on a doomed auto-reconnect.
    const offUnpaired = engine.on('unpaired', ({ reason }) => {
      logger.warn('[sc-player] received unpaired event reason=' + reason);
      clearAllPlayerState();
      onUnpair();
    });

    let started = true;
    void engine.start().catch((error: unknown) => {
      if (!started) return;
      const message = error instanceof Error ? error.message : String(error);
      logger.error('[sc-player] engine start failed: ' + message);
      // A failed bootstrap is a reportable runtime failure — surface it to
      // the dashboard's diagnostics panel.
      engine.reportRuntimeError(error, 'Player engine failed to start: ' + message);
    });

    return () => {
      started = false;
      offStatus();
      offOffline();
      offConfigUpdated();
      offCommand();
      offUnpaired();
      engine.stop();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on configReady + token, NOT config: the engine is created once with the first config and owns subsequent updates itself; recreating it on every `config` change was the flash bug.
  }, [configReady, token]);

  // LOCAL-ONLY unpair: wipe this device's stored state and return to the
  // pairing screen. Makes NO network call on purpose — a network unpair would
  // 401 the player-api with the token being dropped and re-trip the WS
  // auth-rejection circuit-breaker / reconnect loop. Server-side revoke stays
  // with the dashboard + token TTL. Shared by the Ctrl+Shift+U shortcut and the
  // on-screen DisconnectButton so both take the exact same path.
  const handleLocalUnpair = useCallback((): void => {
    clearAllPlayerState();
    onUnpair();
  }, [onUnpair]);

  // Interactive-kiosk layer — the KioskOverlay forwards embedded-app
  // interactions through the live engine. Reads engineRef at call time so it's
  // stable across renders and tolerates the engine not existing yet.
  const emitKioskEvent = useCallback(
    (envelope: ScreenInputEnvelope): Promise<KioskEventAck | null> =>
      engineRef.current?.emitKioskEvent(envelope) ?? Promise.resolve(null),
    [],
  );

  // Ops keyboard escape: Ctrl+Shift+U unpairs.
  useEffect(() => {
    function handleKey(event: KeyboardEvent): void {
      if (event.ctrlKey && event.shiftKey && (event.key === 'U' || event.key === 'u')) {
        event.preventDefault();
        handleLocalUnpair();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
    };
  }, [handleLocalUnpair]);

  // Online status display: show the green "Online" pill for the first
  // ONLINE_STATUS_MS of each (re)connection, then hide it. Going offline hides
  // it at once (the persistent red "Offline" pill takes over). This is what
  // keeps a healthy 24/7 screen free of a permanent status indicator.
  const isOnline = status === 'connected' && !isOffline;
  useEffect(() => {
    if (!isOnline) {
      setOnlinePillVisible(false);
      return;
    }
    setOnlinePillVisible(true);
    const timer = window.setTimeout(
      () => setOnlinePillVisible(false),
      ONLINE_STATUS_MS,
    );
    return () => window.clearTimeout(timer);
  }, [isOnline]);

  // Boot screen while we have no config at all (mode 9).
  //
  // This is a CUSTOMER-FACING surface — the screen is already hanging in a
  // shop or an office. It used to paint a spinner plus the raw fetch error in
  // red ("Failed to fetch"), which reads as a broken installation to everyone
  // who walks past. It now shows the SAME designed placeholder the engine
  // paints for every other non-playing state (live clock, date, screen name)
  // with one plain line, while the effect above retries in the background.
  // The raw error goes to the logger + the diagnostics endpoint, never here.
  if (!config) {
    const storedScreen = getStoredScreen();
    return (
      <main className="sc-screen">
        <div className="sc-center">
          <PlaceholderCard
            screenName={storedScreen?.name ?? ''}
            subline={
              configLoading || !configFailed
                ? 'Getting this screen ready…'
                : 'Reconnecting to Vewport…'
            }
            detail={configFailed ? 'Retrying automatically.' : undefined}
          />
        </div>
      </main>
    );
  }

  return (
    <>
      <div ref={mountRef} className="sc-screen" />
      <StatusPill tone="online" visible={onlinePillVisible} />
      <StatusPill tone="offline" visible={isOffline} />
      <DebugOverlay screen={config.screen} status={status} />
      {/* Whole-screen toggle — F / on-screen button to enter, Esc / F / button
          to revert (remote-friendly). Auto-hides so it never burns in. When
          the operator set "Force fullscreen (auto)" on this screen, any
          gesture enters fullscreen and re-enters after an exit; the prop
          updates live via the engine's configUpdated → setConfig path (absent
          field on old cached configs reads as false). */}
      <FullscreenToggle forceFullscreen={config.screen.forceFullscreen === true} />

      {/* Disconnect (bottom-left, opposite fullscreen). When the org has NOT set
          a disconnect PIN (default), this is LOCAL-ONLY — same clear +
          return-to-pairing path as Ctrl+Shift+U with ZERO network calls. When
          `config.disconnectPinRequired` is set, the confirm step collects a PIN
          and verifies it via `verifyDisconnectPin` (the ONLY network call, on
          the disconnect action only — it never touches the socket) before taking
          that same local unpair path. Auto-hides so it never burns in. */}
      <DisconnectButton
        onDisconnect={handleLocalUnpair}
        pinRequired={config.disconnectPinRequired}
        verifyPin={verifyDisconnectPin}
      />

      {/* Interactive-kiosk overlay — only rendered when this screen has a Kiosk
          App bound (config.activeKioskApp). Signage keeps playing underneath as
          the idle/attract layer; a touch swaps in the interactive app. */}
      {config.activeKioskApp != null && (
        <KioskOverlay
          app={config.activeKioskApp}
          screenId={config.screen.id}
          screenName={config.screen.name}
          organizationId={config.organization.id}
          emitKioskEvent={emitKioskEvent}
        />
      )}

      {/* Tiny corner dot mirrors the pills: it lingers while connecting /
          reconnecting / offline, and during the brief online-confirmation
          window, but disappears once the screen is healthily online so nothing
          permanent sits on a 24/7 wall. */}
      {(!isOnline || onlinePillVisible) && (
        <div
          aria-label={'Connection status: ' + status}
          title={status}
          style={{
            position: 'fixed',
            bottom: '0.75rem',
            left: '0.75rem',
            width: '0.6rem',
            height: '0.6rem',
            borderRadius: '9999px',
            background: statusColor(status),
            boxShadow: '0 0 0 2px rgba(0, 0, 0, 0.6)',
            zIndex: 998,
            pointerEvents: 'none',
            transition: 'background 200ms ease',
          }}
        />
      )}
    </>
  );
}
