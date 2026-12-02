import { useCallback, useEffect, useState } from 'react';
import type { DeviceAuthClaimableScreen } from '@vewport/shared-types';
import {
  ApiError,
  bindDeviceAuth,
  describeErrorForOperator,
  listDeviceAuthScreens,
  type PlayerPairResponse,
} from '../utils/api';
import { logger } from '../utils/logger';

interface DeviceAuthPickerProps {
  /** The one-shot device-claim session the pairing-status poll delivered. */
  sessionToken: string;
  organizationName: string;
  /** Same persist-and-boot the pairing flows use. */
  onPaired: (
    token: string,
    screen: PlayerPairResponse['screen'],
    config: PlayerPairResponse['config'],
  ) => void;
  /** Leave the picker (cancel, or a dead session) — back to the waiting view. */
  onExit: () => void;
}

/**
 * Device-auth choose-on-TV picker (SECURITY.md I-38). Rendered by
 * PairingScreen the moment its pairing-status poll delivers a device-claim
 * session — i.e. a signed-in operator approved THIS display's pairing code at
 * `/activate`. Lists the operator's unpaired screens right on the display —
 * arrow keys / OK on a remote, or a click — plus a trailing "set up as a new
 * screen" entry (server-named: a remote has no text input).
 *
 * The session token lives ONLY in memory — never persisted — and the server
 * revokes it at bind. The operator's account session never reaches this
 * device.
 */
export function DeviceAuthPicker({
  sessionToken,
  organizationName,
  onPaired,
  onExit,
}: DeviceAuthPickerProps): JSX.Element {
  const [screens, setScreens] = useState<DeviceAuthClaimableScreen[] | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [binding, setBinding] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Load the claimable screens once. A dead/expired session exits back to the
  // waiting view (which mints a fresh code by itself).
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    listDeviceAuthScreens(sessionToken, controller.signal)
      .then((list) => {
        if (stopped) return;
        setScreens(list.screens);
      })
      .catch((err: unknown) => {
        if (stopped) return;
        logger.error(
          '[sc-player] device-auth screens fetch failed: ' +
            (err instanceof Error ? err.message : String(err)),
        );
        if (err instanceof ApiError && err.status === 401) {
          onExit();
          return;
        }
        setError(describeErrorForOperator(err));
      });
    return () => {
      stopped = true;
      controller.abort();
    };
  }, [sessionToken, onExit]);

  const selectEntry = useCallback(
    async (index: number): Promise<void> => {
      if (screens === null || binding) return;
      setActiveIndex(index);
      setBinding(true);
      setError(null);
      try {
        const target = screens[index];
        const bundle = target
          ? await bindDeviceAuth(sessionToken, { screenId: target.id })
          : // The trailing "set up as a new screen" entry: server-named.
            await bindDeviceAuth(sessionToken, {});
        onPaired(bundle.token, bundle.screen, bundle.config);
      } catch (err: unknown) {
        const raw = err instanceof Error ? err.message : String(err);
        logger.error('[sc-player] device-auth bind failed: ' + raw);
        // A dead session (expired / already used) leaves to the waiting view,
        // which shows a fresh code; any other failure keeps the picker up with
        // a plain-language message.
        if (err instanceof ApiError && err.status === 401) {
          onExit();
          return;
        }
        setError(describeErrorForOperator(err));
        setBinding(false);
      }
    },
    [screens, binding, sessionToken, onPaired, onExit],
  );

  // Remote-control navigation: ↑/↓ move the highlight, OK/Enter selects,
  // Back/Escape leaves to the waiting view.
  useEffect(() => {
    if (screens === null) return;
    const total = screens.length + 1; // + "new screen" entry
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((i) => (i + 1) % total);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((i) => (i + total - 1) % total);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        setActiveIndex((i) => {
          void selectEntry(i);
          return i;
        });
      } else if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        onExit();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [screens, selectEntry, onExit]);

  const entries: Array<{
    key: string;
    label: string;
    ratio: { w: number; h: number } | null;
  }> =
    screens === null
      ? []
      : [
          ...screens.map((s) => ({
            key: s.id,
            label: s.name,
            ratio: { w: s.resolutionW, h: s.resolutionH },
          })),
          { key: '__new__', label: 'Set up as a new screen', ratio: null },
        ];

  return (
    <main className="sc-screen">
      <div className="sc-center sc-scrollable">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
          <h1 style={{ margin: 0, fontSize: 'clamp(1.4rem, 4vw, 2rem)', fontWeight: 600 }}>
            Choose a screen for this display
          </h1>
          <p className="sc-muted" style={{ margin: 0, maxWidth: '52ch' }}>
            Signed in to{' '}
            <strong style={{ color: 'var(--player-chrome-fg-strong)' }}>
              {organizationName}
            </strong>
            . Use ↑ ↓ and OK on your remote — or click.
          </p>
        </div>

        {screens === null && error === null ? (
          <p className="sc-muted" style={{ fontSize: '1.25rem' }}>
            Loading your screens…
          </p>
        ) : (
          <ul
            data-testid="device-auth-picker"
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              width: 'min(34rem, 92vw)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.5rem',
              maxHeight: '55vh',
              overflowY: 'auto',
            }}
          >
            {entries.map((entry, index) => {
              const active = index === activeIndex;
              return (
                <li key={entry.key}>
                  <button
                    type="button"
                    data-testid={'device-auth-entry-' + entry.key}
                    onClick={() => void selectEntry(index)}
                    disabled={binding}
                    title={
                      entry.ratio
                        ? String(entry.ratio.w) + '×' + String(entry.ratio.h)
                        : undefined
                    }
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.875rem',
                      padding: '0.875rem 1.25rem',
                      borderRadius: '0.625rem',
                      textAlign: 'left',
                      fontSize: 'clamp(1rem, 2.5vw, 1.25rem)',
                      fontWeight: 600,
                      cursor: binding ? 'wait' : 'pointer',
                      background: active
                        ? 'var(--player-chrome-brand)'
                        : 'var(--player-chrome-surface-subtle)',
                      color: active ? 'var(--player-chrome-on-brand)' : 'inherit',
                      border: active
                        ? '2px solid var(--player-chrome-brand)'
                        : '2px solid var(--player-chrome-border-subtle)',
                      transition: 'background 120ms ease, border-color 120ms ease',
                    }}
                  >
                    <RatioGlyph ratio={entry.ratio} />
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      {entry.label}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {binding && (
          <p className="sc-muted" aria-live="polite" style={{ margin: 0, fontSize: '1.1rem' }}>
            Connecting…
          </p>
        )}
        {error !== null && !binding && (
          <div
            role="alert"
            style={{
              color: 'var(--player-chrome-danger-fg)',
              maxWidth: '60ch',
              textAlign: 'center',
              fontSize: '0.95rem',
            }}
          >
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={onExit}
          className="sc-small sc-muted"
          style={{
            background: 'none',
            border: 'none',
            textDecoration: 'underline',
            cursor: 'pointer',
            marginTop: '0.5rem',
          }}
        >
          Cancel and go back
        </button>
      </div>
    </main>
  );
}

/**
 * The screen's shape as a glyph — a rectangle drawn at the actual aspect
 * ratio (landscape wide, portrait tall, square square), so a row reads at a
 * glance without printing the resolution. The exact pixels live in the row's
 * `title`. `null` (the "new screen" entry) renders a dashed plus tile.
 */
function RatioGlyph({ ratio }: { ratio: { w: number; h: number } | null }): JSX.Element {
  const BOX = 34;
  let width = BOX;
  let height = BOX;
  if (ratio && ratio.w > 0 && ratio.h > 0) {
    const r = ratio.w / ratio.h;
    if (r >= 1) {
      width = BOX;
      height = Math.max(10, Math.round(BOX / r));
    } else {
      height = BOX;
      width = Math.max(10, Math.round(BOX * r));
    }
  }
  return (
    <span
      aria-hidden
      style={{
        width: BOX,
        height: BOX,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {ratio ? (
        <span
          style={{
            width,
            height,
            border: '2px solid currentColor',
            borderRadius: 4,
            opacity: 0.85,
            display: 'inline-block',
          }}
        />
      ) : (
        <span
          style={{
            width: BOX,
            height: Math.round(BOX * 0.62),
            border: '2px dashed currentColor',
            borderRadius: 4,
            opacity: 0.85,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '1rem',
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          +
        </span>
      )}
    </span>
  );
}
