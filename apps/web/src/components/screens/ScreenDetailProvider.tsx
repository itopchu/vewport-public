'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import type { Screen } from '@vewport/shared-types';

/**
 * Cross-route state for the screen-detail subtree.
 *
 * A Next.js layout cannot pass props to its route children, but the settings
 * split put co-dependent surfaces in different route segments:
 *
 *  - `deleteArmed` / `deleting` / `onDelete` drive BOTH the topbar delete
 *    button (rendered by `[id]/layout.tsx`) and the danger-zone button on
 *    `/settings/advanced`. Duplicating that state would let an operator arm
 *    one and see the other unarmed — or double-fire `deleteScreen`.
 *  - `openRegenerate` / `refreshScreen` are triggered from the Overview page
 *    but act on state the LAYOUT owns (the pairing modal, the screen fetch).
 *
 * Only state that genuinely crosses a route boundary lives here. Layout-local
 * state (`toggling`, the `regenOpen` boolean itself, the query/loading guards)
 * is deliberately NOT carried — see the note on `openRegenerate` below.
 */
export interface ScreenDetailContextValue {
  /**
   * Always non-null: the layout renders `{children}` only after the screen
   * resolves, so consumers never optional-chain their way through this.
   */
  screen: Screen;
  /** Active org slug, for player/preview URLs on Overview. */
  orgSlug: string | undefined;
  /**
   * Re-fetch the canonical screen and upsert it into the store. Used after an
   * out-of-band state change (unlock, claim) so `locked` flips without a
   * reload.
   */
  refreshScreen: () => void;
  /**
   * Open the layout-owned pairing/regenerate modal. Deliberately a one-way
   * ACTION rather than exposing `regenOpen` + `setRegenOpen`: children only
   * ever need to open it, and carrying the boolean would re-render every
   * sub-page each time the modal toggles.
   */
  openRegenerate: () => void;
  /**
   * Arm-then-confirm delete. First call arms (3s auto-disarm timer lives in
   * the layout), second call performs the delete and routes to `/screens`.
   */
  onDelete: () => Promise<void>;
  deleteArmed: boolean;
  deleting: boolean;
}

const ScreenDetailContext = createContext<ScreenDetailContextValue | null>(null);

export interface ScreenDetailProviderProps extends ScreenDetailContextValue {
  children: ReactNode;
}

/**
 * Flat props (not a single `value` object) so the memo below has real deps to
 * compare instead of one always-fresh object.
 *
 * The three function props must not arrive with a fresh identity on every layout
 * render. `[id]/layout.tsx` hoists them above its early-return guards and wraps
 * each in `useCallback` — but that is a promise the CALL SITE makes, and one
 * this file cannot check. An inline arrow or a plain function declaration there
 * would defeat the memo entirely — `value` would be rebuilt on every `toggling`
 * flip, every pairing-modal toggle and every socket `screen:status` heartbeat,
 * and since a changed context value is the ONE thing that defeats React's
 * bail-out on an unchanged `{children}` element, the whole settings subtree
 * would re-render for state it does not read.
 *
 * So the identity guarantee is enforced HERE rather than at the call site: the
 * live ref keeps the newest closures (assigned during render, matching
 * `useEntityBinding` / `useCanvasWheelZoom`) and the wrappers below stay stable
 * for the component's lifetime. This provider is never memoized, so it always
 * re-renders with the layout and the ref is current before any commit — a click
 * therefore runs the newest `onDelete`, seeing the newest `deleteArmed`, and the
 * arm-then-confirm handshake behaves exactly as with the raw prop. Enforcing it
 * at the seam also means a future edit to the layout cannot silently turn the
 * memo back into a no-op.
 */
export function ScreenDetailProvider({
  screen,
  orgSlug,
  refreshScreen,
  openRegenerate,
  onDelete,
  deleteArmed,
  deleting,
  children,
}: ScreenDetailProviderProps): JSX.Element {
  const handlersRef = useRef({ refreshScreen, openRegenerate, onDelete });
  handlersRef.current = { refreshScreen, openRegenerate, onDelete };

  // Identity-stable for the provider's lifetime; each call reads through the
  // ref, so consumers get the latest closure without the latest closure leaking
  // into the context value's identity.
  const stableRefreshScreen = useCallback((): void => {
    handlersRef.current.refreshScreen();
  }, []);
  const stableOpenRegenerate = useCallback((): void => {
    handlersRef.current.openRegenerate();
  }, []);
  const stableOnDelete = useCallback((): Promise<void> => handlersRef.current.onDelete(), []);

  const value = useMemo<ScreenDetailContextValue>(
    () => ({
      screen,
      orgSlug,
      refreshScreen: stableRefreshScreen,
      openRegenerate: stableOpenRegenerate,
      onDelete: stableOnDelete,
      deleteArmed,
      deleting,
    }),
    [
      screen,
      orgSlug,
      stableRefreshScreen,
      stableOpenRegenerate,
      stableOnDelete,
      deleteArmed,
      deleting,
    ],
  );

  return (
    <ScreenDetailContext.Provider value={value}>
      {children}
    </ScreenDetailContext.Provider>
  );
}

/**
 * Read the screen-detail context. Throws outside the provider rather than
 * returning null — every consumer is a route child of `[id]/layout.tsx`, so a
 * missing provider is a wiring bug that should surface loudly at render, not
 * an optional case each card has to defend against.
 */
export function useScreenDetail(): ScreenDetailContextValue {
  const ctx = useContext(ScreenDetailContext);
  if (!ctx) {
    throw new Error(
      'useScreenDetail must be used inside <ScreenDetailProvider> (screens/[id]/layout.tsx)',
    );
  }
  return ctx;
}
