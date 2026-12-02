'use client';

import {
  useCallback,
  useMemo,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, KeyRound, Loader2, Plus } from 'lucide-react';
import type { PairingVerification, Screen } from '@vewport/shared-types';
import { notify } from '@/lib/notify';
import { cn, formatErrorMessage } from '@/lib/utils';
import { Button } from '@/components/shared/button';
import { Card } from '@/components/shared/card';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { PairingVerifyPanel } from '@/components/screens/PairingVerifyPanel';
import {
  bindDevice,
  confirmPairing,
  createScreen,
} from '@/lib/screens-api';
import { screensKeys, useAllScreensQuery } from '@/hooks/useScreens';
import { useAuthStore } from '@/stores/authStore';

/**
 * Pairing-code alphabet — lockstep with the server's PAIRING_ALPHABET
 * (`screen-token.util.ts`), the player's sanitizer, and PairingScanner:
 * digits 2–9 plus A–H, J, K, M, N, P–Z (excludes 0, 1, I, L, O).
 */
const ALLOWED_CHAR = /[2-9A-HJKMNP-Z]/;

function sanitizeCode(raw: string): string {
  const upper = raw.toUpperCase();
  let out = '';
  for (const ch of upper) {
    if (ch === '-') continue;
    if (ALLOWED_CHAR.test(ch) && out.length < 6) {
      out += ch;
    }
  }
  return out;
}

function formatDisplay(code: string): string {
  if (code.length <= 3) return code;
  return code.slice(0, 3) + '-' + code.slice(3, 6);
}

/** The bind that is currently mid-flight (or mid-confirmation). */
interface ActiveBind {
  screen: Screen;
  verification: PairingVerification | null;
}

/**
 * The screen's shape as a glyph — a rectangle drawn at the actual aspect
 * ratio (landscape wide, portrait tall), replacing a printed resolution. The
 * exact pixels live in the row's `title`. Colocated (first consumer); promote
 * to `components/shared` when a second list wants it (Rule 14).
 */
function RatioGlyph({ w, h }: { w: number; h: number }): JSX.Element {
  const BOX = 24;
  let width = BOX;
  let height = BOX;
  if (w > 0 && h > 0) {
    const r = w / h;
    if (r >= 1) {
      width = BOX;
      height = Math.max(8, Math.round(BOX / r));
    } else {
      height = BOX;
      width = Math.max(8, Math.round(BOX * r));
    }
  }
  return (
    <span
      aria-hidden
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-text-tertiary"
    >
      <span
        className="inline-block rounded-[3px] border-2 border-current"
        style={{ width, height }}
      />
    </span>
  );
}

/**
 * `/claim` — the page a phone lands on after scanning the QR a display shows
 * while waiting to be paired (`<portal>/claim?code=XXXXXX`). The selection
 * happens HERE, on the operator's own signed-in device: pick one of the
 * workspace's unpaired screens (or name a new one) and the display binds and
 * starts playing. Mutual confirmation (when the workspace enables it) runs
 * through the same shared PairingVerifyPanel as the in-dashboard scanner.
 *
 * Deliberately NOT a login-on-the-TV flow: the display only ever holds a
 * screen-scoped token — the operator's session stays on the phone.
 */
export function ClaimDevicePage(): JSX.Element {
  const t = useTranslations('screens.claim');
  // The scan/bind toasts and the verification copy are shared with the
  // in-dashboard scanner — same flow, same wording.
  const tScan = useTranslations('screens.pairing.scan');
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const orgId = useAuthStore((s) => s.activeOrgId);

  // The code from the scanned QR; editable so a mistyped/expired code can be
  // re-entered on this page without re-scanning.
  const [code, setCode] = useState<string>(() =>
    sanitizeCode(searchParams?.get('code') ?? ''),
  );
  const [binding, setBinding] = useState<boolean>(false);
  const [activeBind, setActiveBind] = useState<ActiveBind | null>(null);
  const [phraseConfirmed, setPhraseConfirmed] = useState<boolean>(false);
  const [confirming, setConfirming] = useState<boolean>(false);
  const [boundScreen, setBoundScreen] = useState<Screen | null>(null);
  const [newName, setNewName] = useState<string>('');
  const [creating, setCreating] = useState<boolean>(false);

  const screensQuery = useAllScreensQuery();

  // Claimable = screens with no device token. `locked` is the derived
  // "currently bound" state; a locked screen refuses pair attempts anyway,
  // so it never belongs in this picker.
  const claimable = useMemo<Screen[]>(
    () =>
      (screensQuery.data ?? [])
        .filter((s) => s.locked !== true)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [screensQuery.data],
  );
  const pairedCount =
    (screensQuery.data?.length ?? 0) - claimable.length;

  const codeReady = code.length === 6;

  const finishBound = useCallback(
    (screen: Screen): void => {
      setBoundScreen(screen);
      setActiveBind(null);
      setConfirming(false);
      setBinding(false);
      notify.success(tScan('toast.bound'));
      // The screen just flipped to bound/locked — refetch every screens view.
      void queryClient.invalidateQueries({ queryKey: screensKeys.all(orgId) });
    },
    [queryClient, orgId, tScan],
  );

  const handleBindError = useCallback(
    (error: unknown): void => {
      const message = formatErrorMessage(error);
      if (/invalid|expired/i.test(message)) {
        notify.error(tScan('toast.invalidCode'));
      } else {
        notify.error(tScan('toast.failed', { message }));
      }
    },
    [tScan],
  );

  const bindTo = useCallback(
    async (screen: Screen): Promise<void> => {
      if (!codeReady || binding || confirming) return;
      setBinding(true);
      setActiveBind({ screen, verification: null });
      try {
        const result = await bindDevice(screen.id, code);
        if (!result.bound) {
          // Mutual confirmation ON: phrase issued, no token yet. Show the
          // shared verify panel; the display shows the same phrase.
          setActiveBind({ screen, verification: result.verification });
          setPhraseConfirmed(false);
          setBinding(false);
          return;
        }
        finishBound(screen);
      } catch (error: unknown) {
        handleBindError(error);
        setActiveBind(null);
        setBinding(false);
      }
    },
    [code, codeReady, binding, confirming, finishBound, handleBindError],
  );

  const handleConfirm = useCallback(async (): Promise<void> => {
    if (!activeBind?.verification || !phraseConfirmed || confirming) return;
    setConfirming(true);
    try {
      await confirmPairing(activeBind.screen.id, activeBind.verification.deviceId);
      finishBound(activeBind.screen);
    } catch (error: unknown) {
      const message = formatErrorMessage(error);
      if (/expired|already|progress|paired/i.test(message)) {
        // Phrase gone (expired / already consumed). The display mints a fresh
        // code by itself — back to the picker so the operator can rescan.
        notify.error(tScan('verification.expired'));
        setActiveBind(null);
        setPhraseConfirmed(false);
      } else {
        notify.error(tScan('toast.failed', { message }));
      }
      setConfirming(false);
    }
  }, [activeBind, phraseConfirmed, confirming, finishBound, tScan]);

  const handleCreateAndBind = useCallback(async (): Promise<void> => {
    const name = newName.trim();
    if (name.length === 0 || !codeReady || creating || binding) return;
    setCreating(true);
    try {
      // Server assigns defaults (orientation, resolution, site); the screen's
      // settings pages tune them later — the point HERE is speed to glass.
      const created = await createScreen({ name });
      setNewName('');
      await bindTo(created.screen);
    } catch (error: unknown) {
      notify.error(tScan('toast.failed', { message: formatErrorMessage(error) }));
    } finally {
      setCreating(false);
    }
  }, [newName, codeReady, creating, binding, bindTo, tScan]);

  const handleCodeChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      setCode(sanitizeCode(event.target.value));
    },
    [],
  );

  const handleNameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void handleCreateAndBind();
      }
    },
    [handleCreateAndBind],
  );

  // ---------------------------------------------------------------- success
  if (boundScreen) {
    return (
      <div className="mx-auto flex w-full max-w-md flex-col gap-4">
        <Card className="flex flex-col items-center gap-3 p-6 text-center">
          <CheckCircle2
            className="h-10 w-10 text-[color:var(--tone-success-fg)]"
            aria-hidden
          />
          <div>
            <h1 className="text-lg font-semibold text-text-primary">
              {t('success.title')}
            </h1>
            <p className="mt-1 text-sm text-text-secondary">
              {t('success.subtitle', { name: boundScreen.name })}
            </p>
          </div>
          <div className="mt-2 flex w-full flex-col gap-2">
            <Button asChild className="w-full">
              <Link href={`/screens/${boundScreen.slug}`}>
                {t('success.openScreen')}
              </Link>
            </Button>
            <Button asChild variant="secondary" className="w-full">
              <Link href="/dashboard">{t('success.goDashboard')}</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  // ----------------------------------------------------- mutual confirmation
  if (activeBind?.verification) {
    return (
      <div className="mx-auto w-full max-w-md">
        <Card className="p-4 sm:p-6">
          <PairingVerifyPanel
            verification={activeBind.verification}
            phraseConfirmed={phraseConfirmed}
            onPhraseConfirmedChange={setPhraseConfirmed}
            confirming={confirming}
            onConfirm={() => void handleConfirm()}
          />
        </Card>
      </div>
    );
  }

  // ------------------------------------------------------------------ picker
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-text-primary">{t('title')}</h1>
        <p className="mt-1 text-sm text-text-secondary">{t('subtitle')}</p>
      </div>

      {/* The code the QR carried — visible and editable so an expired code
          can be replaced by the fresh one the display is now showing. */}
      <Card className="flex flex-col gap-2 p-4">
        <label
          htmlFor="claim-code"
          className="flex items-center gap-1.5 text-sm font-medium text-text-secondary"
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden />
          {t('codeLabel')}
        </label>
        <input
          id="claim-code"
          type="text"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={formatDisplay(code)}
          onChange={handleCodeChange}
          placeholder="XXX-XXX"
          disabled={binding || creating}
          className={cn(
            'w-full rounded-md border border-border bg-bg-tertiary px-4 py-2.5 text-center',
            'font-mono text-xl font-semibold uppercase tracking-[0.3em] text-text-primary outline-none transition-colors',
            'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
          )}
        />
        {!codeReady && (
          <p className="text-xs text-text-tertiary">{t('codeHint')}</p>
        )}
      </Card>

      <div>
        <h2 className="text-sm font-semibold text-text-primary">
          {t('chooseTitle')}
        </h2>
        <p className="mt-0.5 text-xs text-text-tertiary">{t('chooseSubtitle')}</p>
      </div>

      {screensQuery.isLoading ? (
        <div className="flex justify-center py-8">
          <LoadingSpinner label={t('loading')} />
        </div>
      ) : screensQuery.isError ? (
        <QueryError
          error={screensQuery.error}
          onRetry={() => void screensQuery.refetch()}
        />
      ) : (
        <>
          {claimable.length === 0 ? (
            <Card className="p-4 text-center text-sm text-text-secondary">
              {t('empty')}
            </Card>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="claim-screen-list">
              {claimable.map((screen) => {
                const isBinding =
                  binding && activeBind?.screen.id === screen.id;
                return (
                  <li key={screen.id}>
                    <button
                      type="button"
                      onClick={() => void bindTo(screen)}
                      disabled={!codeReady || binding || creating}
                      title={`${screen.resolutionW}×${screen.resolutionH}`}
                      className={cn(
                        'flex min-h-11 w-full items-center gap-3 rounded-lg border border-border bg-bg-secondary px-4 py-3 text-left transition-colors',
                        'hover:border-[color:var(--border-2)] hover:bg-bg-tertiary',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary',
                        'disabled:cursor-not-allowed disabled:opacity-60',
                      )}
                      data-testid={`claim-screen-${screen.id}`}
                    >
                      <RatioGlyph
                        w={screen.resolutionW}
                        h={screen.resolutionH}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-text-primary">
                          {screen.name}
                        </span>
                      </span>
                      {isBinding ? (
                        <Loader2
                          className="h-4 w-4 shrink-0 animate-spin text-text-secondary"
                          aria-hidden
                        />
                      ) : (
                        <span className="shrink-0 text-xs font-medium text-accent-text">
                          {t('connect')}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Or mint a brand-new screen and bind it in one step. */}
          <Card className="flex flex-col gap-2 p-4">
            <label
              htmlFor="claim-new-name"
              className="flex items-center gap-1.5 text-sm font-medium text-text-secondary"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {t('create.title')}
            </label>
            <div className="flex gap-2">
              <input
                id="claim-new-name"
                type="text"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={handleNameKeyDown}
                placeholder={t('create.namePlaceholder')}
                disabled={creating || binding}
                maxLength={80}
                className={cn(
                  'min-h-11 min-w-0 flex-1 rounded-md border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary outline-none transition-colors',
                  'focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted',
                )}
              />
              <Button
                type="button"
                onClick={() => void handleCreateAndBind()}
                disabled={
                  newName.trim().length === 0 || !codeReady || creating || binding
                }
                className="shrink-0 gap-1.5"
              >
                {creating && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                )}
                <span>{t('create.submit')}</span>
              </Button>
            </div>
          </Card>

          {pairedCount > 0 && (
            <p className="text-center text-xs text-text-tertiary">
              {t('pairedNote', { count: pairedCount })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
