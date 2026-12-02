import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ScreenDiagnosticKind } from '@vewport/shared-types';
import { logger } from '../utils/logger';
import { postDiagnostic } from '../utils/api';
import { getStoredConfig, getStoredScreen } from '../utils/storage';
import { env } from '../utils/env';
import {
  CRASH_BUDGET_WINDOW_MS,
  CRASH_RELOAD_BUDGET,
  registerCrash,
} from '../utils/crash-storage';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  /**
   * The raw exception text. Kept for the DIAGNOSTIC POST and for the
   * debug-build overlay only — never painted on a production screen (see
   * `render`): a minified stack in a shop window is a business-visible
   * failure.
   */
  errorMessage: string;
  /** Whole seconds left on the self-heal countdown; 0 once it has fired. */
  secondsRemaining: number;
  /** True once the reload budget is spent — calm hold screen, no countdown. */
  budgetExhausted: boolean;
}

const AUTO_RELOAD_DELAY_MS = 10_000;
const COUNTDOWN_TICK_MS = 1_000;

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  private reloadTimer: number | null = null;
  private countdownTimer: number | null = null;
  private retryTimer: number | null = null;
  /** Charges the persisted budget exactly once per crash episode. */
  private crashCharged = false;
  /** Memoised screen name; `undefined` until the first fallback render. */
  private cachedScreenName: string | null | undefined;

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      secondsRemaining: Math.round(AUTO_RELOAD_DELAY_MS / 1000),
      budgetExhausted: false,
    };
  }

  static getDerivedStateFromError(
    error: unknown,
  ): Pick<ErrorBoundaryState, 'hasError' | 'errorMessage'> {
    const message = error instanceof Error ? error.message : String(error);
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    logger.error('[sc-player] boundary caught', error, info);
    this.reportCrash(error);
    // React can call componentDidCatch more than once while the tree unwinds;
    // the budget must be charged once per crash EPISODE, not per catch.
    if (this.crashCharged) return;
    this.crashCharged = true;

    const verdict = registerCrash();
    if (!verdict.mayReload) {
      logger.error(
        '[sc-player] RENDER-CRASH RELOAD BUDGET EXHAUSTED: ' +
          String(verdict.count) +
          ' crashes within the last hour (budget ' +
          String(CRASH_RELOAD_BUDGET) +
          ') — presumed a deterministic render crash; suppressing the ' +
          'self-heal reload loop and holding the standby screen instead of ' +
          'reload-cycling a live display',
      );
      this.setState({ budgetExhausted: true, secondsRemaining: 0 });
      this.scheduleQuietRetry();
      return;
    }
    this.startSelfHealReload();
  }

  /**
   * Best-effort crash report. A React error-boundary catch is a hard
   * RENDERER failure — the engine (and its DiagnosticsReporter) is being
   * torn down, so we POST directly here. Fire-and-forget: a failed report
   * must never compound the crash.
   */
  private reportCrash(error: unknown): void {
    try {
      const config = getStoredConfig();
      if (!config) return;
      const message = error instanceof Error ? error.message : String(error);
      const stack =
        error instanceof Error && typeof error.stack === 'string'
          ? error.stack
          : undefined;
      void postDiagnostic(config.screen.id, {
        kind: ScreenDiagnosticKind.RENDERER,
        message: 'Player crashed: ' + message,
        stack,
        userAgent:
          typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
        ts: new Date().toISOString(),
        recovered: false,
      }).catch((reportError: unknown) => {
        const err =
          reportError instanceof Error
            ? reportError
            : new Error(String(reportError));
        logger.warn('[sc-player] crash diagnostic POST failed: ' + err.message);
      });
    } catch (reportError: unknown) {
      const err =
        reportError instanceof Error
          ? reportError
          : new Error(String(reportError));
      logger.warn('[sc-player] crash diagnostic report threw: ' + err.message);
    }
  }

  /**
   * Within budget: the original behaviour — one reload after
   * {@link AUTO_RELOAD_DELAY_MS}, with a live countdown so anyone watching
   * the wall sees a deliberate wait rather than a frozen screen.
   */
  private startSelfHealReload(): void {
    if (this.reloadTimer !== null) return;
    const deadline = Date.now() + AUTO_RELOAD_DELAY_MS;
    this.countdownTimer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      this.setState({ secondsRemaining: remaining });
    }, COUNTDOWN_TICK_MS);
    this.reloadTimer = window.setTimeout(() => {
      this.reloadNow();
    }, AUTO_RELOAD_DELAY_MS);
  }

  /**
   * Budget spent: the 10-second loop is OFF. The boundary tore the whole app
   * down with it, so nothing else in this document can ever reload the page —
   * without a long-horizon retry the screen would stay dead until someone
   * physically power-cycles the device, even after the offending content or
   * build was fixed. So we schedule exactly ONE reload a full budget window
   * later: the crash record ages out over that window, so the worst possible
   * steady state is a short reload burst once an hour behind a calm standby
   * card — never the customer-visible 10-second flicker loop.
   */
  private scheduleQuietRetry(): void {
    if (this.retryTimer !== null) return;
    this.retryTimer = window.setTimeout(() => {
      this.reloadNow();
    }, CRASH_BUDGET_WINDOW_MS);
  }

  /**
   * The ONE reload seam (mirrors `PlayerEngine.reloadPlayer`): jsdom's
   * `window.location` is non-configurable, so tests pin the loop behaviour by
   * spying this method — and every reload path must therefore route through
   * it, never call `window.location.reload()` directly.
   */
  private reloadNow(): void {
    window.location.reload();
  }

  /**
   * The screen's own name, for a holding card that reads as "this screen".
   * Read from localStorage at FALLBACK-RENDER time, not at construction: the
   * boundary mounts before pairing, so a device that paired during this
   * session would otherwise show an anonymous card. Memoised because the
   * countdown re-renders once a second.
   */
  private get screenName(): string | null {
    if (this.cachedScreenName === undefined) {
      const name = getStoredScreen()?.name ?? getStoredConfig()?.screen.name;
      this.cachedScreenName =
        typeof name === 'string' && name.trim().length > 0 ? name : null;
    }
    return this.cachedScreenName;
  }

  componentWillUnmount(): void {
    if (this.reloadTimer !== null) {
      window.clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    if (this.countdownTimer !== null) {
      window.clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /**
   * The raw exception text, DEBUG BUILDS ONLY (`VITE_PLAYER_DEBUG=1` or a dev
   * build — the same gate as verbose logging). On a production screen the
   * message is reported to the dashboard and never painted.
   */
  private renderDebugDetail(): ReactNode {
    if (!env.debugLogging || !this.state.errorMessage) return null;
    return (
      <pre
        className="sc-small"
        style={{
          margin: 0,
          maxWidth: '60ch',
          whiteSpace: 'pre-wrap',
          textAlign: 'left',
          color: 'var(--player-chrome-fg-subtle)',
        }}
      >
        {this.state.errorMessage}
      </pre>
    );
  }

  private renderScreenName(): ReactNode {
    if (!this.screenName) return null;
    return (
      <div
        style={{
          fontSize: '0.9375rem',
          fontWeight: 600,
          color: 'var(--player-chrome-fg-strong)',
        }}
      >
        {this.screenName}
      </div>
    );
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;

    if (this.state.budgetExhausted) {
      return (
        <main className="sc-screen">
          <div className="sc-center">
            {this.renderScreenName()}
            <h1 style={{ margin: 0, fontSize: '2rem', fontWeight: 600 }}>
              Standing by
            </h1>
            <p className="sc-muted" style={{ margin: 0, maxWidth: '46ch' }}>
              This screen will start again automatically.
            </p>
            {this.renderDebugDetail()}
          </div>
        </main>
      );
    }

    const seconds = this.state.secondsRemaining;
    return (
      <main className="sc-screen">
        <div className="sc-center">
          <div className="sc-spinner" aria-hidden="true" />
          {this.renderScreenName()}
          <h1 style={{ margin: 0, fontSize: '2rem', fontWeight: 600 }}>
            Reconnecting…
          </h1>
          <p className="sc-small sc-muted" style={{ margin: 0 }}>
            {seconds > 0
              ? 'Resuming in ' +
                String(seconds) +
                (seconds === 1 ? ' second' : ' seconds')
              : 'Resuming…'}
          </p>
          {this.renderDebugDetail()}
        </div>
      </main>
    );
  }
}
