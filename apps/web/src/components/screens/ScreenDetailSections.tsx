'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { Screen } from '@vewport/shared-types';
import { ScreenDetailNav } from '@/components/screens/ScreenDetailNav';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { screenRouteSubPath } from '@/lib/screen-route';

export interface ScreenDetailSectionsProps {
  screen: Screen;
  /** The active section's route content, already wrapped in its provider. */
  children: ReactNode;
}

/**
 * Section rail + guarded content column for the screen-detail subtree.
 *
 * Extracted from `[id]/layout.tsx` rather than inlined there: that layout is the
 * data shell (screen fetch, groups fetch, delete/toggle handlers, breadcrumb,
 * four early-return guards) and this is nav chrome. Keeping them apart also
 * keeps the unsaved-changes guard below testable against a stub form instead of
 * behind the layout's whole mock surface — TanStack, both stores, the topbar and
 * the pairing modal.
 *
 * `grid-cols-1` and `minmax(0,1fr)` are load-bearing (same fix as
 * `(dashboard)/settings/layout.tsx`): without them the rail's horizontally
 * scrollable chip strip stretches the whole page below `lg`. `min-w-0` on the
 * content column does the same job for wide form rows.
 *
 * Rail is 11rem, not the 13rem of `/settings` — four short labels sit in it and
 * the page stays at the detail shell's `max-w-4xl` rather than widening to the
 * 72rem of the org settings tree.
 */
export function ScreenDetailSections({
  screen,
  children,
}: ScreenDetailSectionsProps): JSX.Element {
  const t = useTranslations('screens');
  const { contentRef, confirmElement, hasUnsavedEdits } = useUnsavedSettingsGuard();

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[11rem_minmax(0,1fr)]">
      {/* Portaled to <body> by DialogContent, so it never lands as a grid item. */}
      {confirmElement}
      {/* The rail and its marker share one grid item: three top-level children
          would auto-flow the marker into the row BELOW the content column on
          desktop and to the very bottom of the page on mobile.

          The STICKY box is this wrapper, not the <nav> (hence `sticky={false}`
          below): with the nav owning it, the marker was a static sibling that
          scrolled up INTO the pinned rail on long forms — neither the nav nor
          the idle chips are opaque and `--tone-warning-bg` is a color-mix with
          transparent, so marker text and chip labels rendered on top of each
          other before the marker vanished entirely. It has to stand exactly
          while the operator scrolls down to reach Save. */}
      {/* Offset = app topbar (3.5rem + safe-top, `layout/topbar.tsx`) + the
          sticky ScreenDetailTopBar directly above (~4.75rem at lg) + breathing
          room. The rail's default `lg:top-6` assumes nothing pinned above it;
          here TWO bars are, and the rail slid up underneath the detail bar's
          translucent blur, rendering both illegibly on top of each other. */}
      <div className="lg:sticky lg:top-[calc(9.25rem+var(--safe-top))] lg:self-start">
        <ScreenDetailNav screen={screen} />
        {hasUnsavedEdits ? (
          // Announce the pending edit next to the control that would discard it.
          // The confirm dialog alone is a late warning — it only speaks once the
          // operator has already committed to leaving; this is the standing cue
          // that a Save is owed on THIS section. Warning tone, not danger: an
          // unsaved edit is a pending state, not an error.
          <p
            role="status"
            data-testid="screen-settings-unsaved-badge"
            className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-[color:var(--tone-warning-bg)] px-2 py-1 text-2xs font-medium text-[color:var(--tone-warning-fg)]"
          >
            <span
              aria-hidden
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[color:var(--tone-warning-fg)]"
            />
            {t('detail.settings.unsaved.badge')}
          </p>
        ) : null}
      </div>
      <div ref={contentRef} className="min-w-0">
        {children}
      </div>
    </div>
  );
}

/**
 * Marker for the duplicate history entry the popstate arm parks on top of the
 * current URL. Spread onto Next's OWN history state rather than replacing it:
 * the App Router keeps its route tree in `history.state`, and a bare `null`
 * state on an entry the operator can navigate back onto leaves the router
 * unable to restore that tree.
 */
const SENTINEL_KEY = '__vewportUnsavedSentinel';

function pushSentinel(): void {
  const state: Record<string, unknown> = {
    ...(window.history.state as Record<string, unknown> | null),
    [SENTINEL_KEY]: true,
  };
  window.history.pushState(state, '', window.location.href);
}

/**
 * Drop the sentinel when the guard disarms (saved, reverted, or unmounted) —
 * otherwise a Back press after a successful save lands on a duplicate of the
 * page the operator is already looking at and reads as a dead button. Guarded
 * on the marker: when the guard disarms BECAUSE the operator navigated away,
 * the sentinel is no longer the current entry and must be left alone.
 */
function dropSentinel(): void {
  const state = window.history.state as Record<string, unknown> | null;
  if (state?.[SENTINEL_KEY] === true) window.history.back();
}

/**
 * Blocks navigation out of a settings section while a card holds unsaved edits.
 *
 * WHY THIS EXISTS: pre-split, all eight settings fields shared one `useForm`
 * and one Save, so there was no in-Settings navigation to lose work to. Sibling
 * routes turn "type a name, hop to Display to also fix the resolution" — the
 * primary interaction path — into silent data loss: the rail item is a `<Link>`,
 * React unmounts the card, and the edit is gone with no prompt, no toast, and no
 * visual cue.
 *
 * HOW DIRTINESS IS READ: by probing the content column for an enabled submit
 * button rather than by holding shared state. Every card is contractually
 * `<Button type="submit" disabled={!isDirty || isSubmitting}>`, so an enabled
 * submit is exactly React Hook Form's `isDirty` — no false positives from a
 * value that was typed and then reverted, which an input/change listener would
 * produce. The alternative (a dirty store each card writes into) would put the
 * guard's correctness in three files that can silently stop publishing; here a
 * card that breaks the invariant over-prompts rather than going quiet, which is
 * the safe direction to fail in. A save in flight reads as clean on purpose:
 * the PATCH is a detached promise and completes regardless of the unmount.
 *
 * WHY IT NOW SPANS OVERVIEW TOO: the guard used to live in `settings/layout.tsx`,
 * so its mount boundary happened to mean "a settings section is on screen".
 * Merging the two navs into one rail dissolved that boundary — but the mount was
 * never what scoped the guard. The DOM probe is: it asks the CONTENT COLUMN
 * whether a dirty form is in it, and Overview renders no `<form>` at all, so
 * every entry point short-circuits at `probeUnsavedEdits()`. Overview joining
 * the rail is in fact why the guard has to live up here — leaving the settings
 * routes for Overview now costs the same edits as hopping between them, and a
 * guard mounted below the rail could not see that click coming.
 *
 * THE THREE ARMS: an anchor-click capture listener (in-app links),
 * `beforeunload` (tab close, reload, external links) and `popstate` (browser
 * Back/Forward). All three are needed — none of them observes the others' exit:
 * `beforeunload` is silent for SPA history navigation, and a history pop
 * produces no click to capture.
 */
function useUnsavedSettingsGuard(): {
  contentRef: RefObject<HTMLDivElement>;
  confirmElement: JSX.Element;
  /** Render flag for the rail's marker — see the mirror effect below. */
  hasUnsavedEdits: boolean;
} {
  const router = useRouter();
  const t = useTranslations('screens');
  const { confirm, confirmElement } = useConfirm();
  const contentRef = useRef<HTMLDivElement>(null);
  const [isDirty, setIsDirty] = useState(false);

  const probeUnsavedEdits = useCallback(
    (): boolean =>
      contentRef.current?.querySelector('form button[type="submit"]:not([disabled])') != null,
    [],
  );

  // One options object for BOTH exit paths (link click and history pop). Two
  // literals would be free to drift into two different warnings for the same
  // loss — the body and the explicit action label are what make either one
  // actionable, so they have to be the same words wherever the prompt fires.
  const confirmOptions = useCallback(
    () => ({
      title: t('detail.settings.unsaved.confirmTitle'),
      // The body is what makes this actionable — a bare title tells the operator
      // there are unsaved changes but not what leaving costs.
      body: t('detail.settings.unsaved.confirmBody'),
      // Explicit label plus destructive styling: the default "Confirm" gives no
      // clue which button keeps the work.
      confirmLabel: t('detail.settings.unsaved.confirmAction'),
      destructive: true,
    }),
    [t],
  );

  // Mirror the probe into state so the rail can SHOW the pending edit. Without
  // this the guard is mute until the operator tries to leave — the finding was
  // as much about the missing cue as about the missing prompt. A MutationObserver
  // rather than a render-time read: the submit button's `disabled` flips inside
  // the CARD's render (RHF re-renders on the first keystroke) and that never
  // re-renders this component, so there is no React signal to hang the flag on.
  // `childList` matters as much as the attribute — section navigation swaps the
  // whole form, and the incoming card starts clean.
  useEffect(() => {
    const node = contentRef.current;
    if (!node) return undefined;
    const sync = (): void => setIsDirty(probeUnsavedEdits());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(node, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled'],
    });
    return (): void => observer.disconnect();
  }, [probeUnsavedEdits]);

  // Tab close / reload / external link. Same shape as the composer and
  // video-wall editors, which is the established precedent for this guard.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!probeUnsavedEdits()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return (): void => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [probeUnsavedEdits]);

  // In-app navigation. Listening on `document` in the CAPTURE phase — not on
  // the rail — because the rail is only the likeliest exit: the sidebar and the
  // breadcrumb lose the same edits and live in components this one cannot reach.
  //
  // Capture on `document` runs before React's root-container listener, so the
  // native event is already `defaultPrevented` by the time next/link's onClick
  // reads it (`link.js` bails on `e.defaultPrevented` before `linkClicked`).
  // That is what actually stops the route change; `router.push` re-issues it
  // once the operator has agreed to drop the edits.
  useEffect(() => {
    const onClickCapture = (event: MouseEvent): void => {
      // Modified / non-primary clicks open a new tab or a context menu — this
      // document is not going anywhere, so there is nothing to guard.
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      // Something upstream already cancelled this click; re-prompting for a
      // navigation that is not going to happen would be pure noise.
      if (event.defaultPrevented) return;
      if (!(event.target instanceof Element)) return;

      const anchor = event.target.closest('a');
      if (!anchor || anchor.hasAttribute('download') || anchor.target === '_blank') return;

      const href = anchor.getAttribute('href');
      // Internal route changes only. A bare hash scrolls without unmounting,
      // and an external href triggers `beforeunload` above — prompting here
      // too would double-ask.
      if (!href?.startsWith('/')) return;
      // Re-clicking the current section does not unmount the card. Compared on
      // the sub-path below the identifier segment, never on raw equality: the
      // href carries `screen.slug` while the pathname may carry the screen's
      // UUID (ScreenIdPipe accepts either) or a stale slug right after a rename,
      // so `===` misses on exactly the URLs the nav is built to survive. It then
      // prompts for a click that changes nothing — and "Discard and leave"
      // pushes the slug URL, which swaps the `[id]` segment, remounts the card
      // and destroys the very edit the prompt offered to protect.
      const currentSub = screenRouteSubPath(window.location.pathname);
      if (currentSub !== null && screenRouteSubPath(href) === currentSub) return;

      // Probed live rather than read off `isDirty`: the mirrored state is one
      // MutationObserver tick behind, and a click that lands inside that window
      // must still be caught. It is also what keeps this listener inert on
      // Overview, which renders no form for the probe to find.
      if (!probeUnsavedEdits()) return;

      event.preventDefault();
      void (async (): Promise<void> => {
        const leave = await confirm(confirmOptions());
        if (leave) router.push(href);
      })();
    };

    document.addEventListener('click', onClickCapture, true);
    return (): void => document.removeEventListener('click', onClickCapture, true);
  }, [confirm, confirmOptions, probeUnsavedEdits, router]);

  // Browser Back / Forward (and Alt+←, and the mouse back button). Neither of
  // the arms above sees these: `beforeunload` does not fire for an in-app SPA
  // history navigation, and there is no anchor click to capture — so Back was a
  // silent hole straight through the guard. The merged rail widens it: with all
  // four sections now peers one click apart, Back IS the natural "return to the
  // section I came from" gesture, and its target is usually another guarded
  // sibling.
  //
  // A pop cannot be cancelled, only undone: `history.go(1)`-style re-push after
  // the fact is the only lever the platform gives. So arm a sentinel entry the
  // first time the section turns dirty — the pop then lands on the sentinel
  // (same URL, no route change) instead of on the previous section, and we
  // re-push it to keep the guard armed while the dialog is open.
  useEffect(() => {
    if (!isDirty) return undefined;
    pushSentinel();

    const onPopState = (): void => {
      if (!probeUnsavedEdits()) return;
      // Re-arm immediately, before awaiting: the operator can press Back again
      // while the dialog is open, and an unguarded second pop would leave.
      pushSentinel();
      void (async (): Promise<void> => {
        const leave = await confirm(confirmOptions());
        // `go(-2)`, not `back()`: one step for the sentinel just re-pushed and
        // one for the entry the operator actually asked for. Two chained
        // `back()` calls in the same task are not reliably applied as two.
        if (leave) window.history.go(-2);
      })();
    };

    window.addEventListener('popstate', onPopState);
    return (): void => {
      window.removeEventListener('popstate', onPopState);
      dropSentinel();
    };
  }, [confirm, confirmOptions, isDirty, probeUnsavedEdits]);

  return { contentRef, confirmElement, hasUnsavedEdits: isDirty };
}
