import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ScreenOrientation, ScreenStatus, type Screen } from '@vewport/shared-types';

/**
 * Guards the unsaved-changes behaviour of the screen-detail shell.
 *
 * The route split turned "type a name, hop to Display" from a Radix section
 * toggle into a route change that unmounts a live `useForm`. These tests pin the
 * two halves of the fix: the standing marker beside the rail, and the confirm
 * that intercepts the click before `next/link` ever sees it.
 *
 * Dirtiness is read off an enabled `form button[type="submit"]` — the contract
 * every settings card renders — so the children here are deliberately raw forms
 * rather than the real cards. That keeps the suite about the guard and lets the
 * cards' own suites own their form wiring. It is also why the Overview case
 * below renders NO form: that is exactly what the real Overview route does, and
 * it is the whole reason the guard can safely span all four sections.
 */
const CATALOG: Record<string, string> = {
  'screens.detail.settings.unsaved.badge': 'Unsaved changes',
  'screens.detail.settings.unsaved.confirmTitle': 'Discard unsaved changes?',
  'screens.detail.settings.unsaved.confirmBody':
    "This section has changes you haven't saved yet. Leaving now discards them.",
  'screens.detail.settings.unsaved.confirmAction': 'Discard and leave',
  'screens.detail.tabs.ariaLabel': 'Screen sections',
  'screens.detail.tabs.overview': 'Overview',
  'screens.detail.settings.nav.general': 'General',
  'screens.detail.settings.nav.display': 'Display',
  'screens.detail.settings.nav.advanced': 'Advanced',
};

vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => {
    const t = (key: string): string => CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`;
    t.rich = (key: string): string => t(key);
    return t;
  },
  useLocale: (): string => 'en',
}));

const h = vi.hoisted(() => ({
  routerPush: vi.fn(),
  // Queued answer for the next confirm() call, so a test can drive both the
  // "discard" and the "stay" branch without a real dialog.
  confirmAnswer: true,
  confirmCalls: [] as Record<string, unknown>[],
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'lobby-screen-a7k3' }),
  useRouter: () => ({ push: h.routerPush, replace: vi.fn() }),
  usePathname: () => '/screens/lobby-screen-a7k3/settings',
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.PropsWithChildren<{ href: string }>): JSX.Element => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// Stubbed rather than rendered: the real dialog is Radix + portals, and what
// this suite needs to assert is WHICH options the guard passes and how it
// branches on the answer.
vi.mock('@/components/shared/confirm-dialog', () => ({
  useConfirm: () => ({
    confirm: (opts: Record<string, unknown>): Promise<boolean> => {
      h.confirmCalls.push(opts);
      return Promise.resolve(h.confirmAnswer);
    },
    confirmElement: <div data-testid="stub-confirm" />,
  }),
}));

import Link from 'next/link';
import { ScreenDetailSections } from '../ScreenDetailSections';

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: 'screen-uuid-1',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-screen-a7k3',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: 1920,
    resolutionH: 1080,
    status: ScreenStatus.ONLINE,
    enabled: true,
    isSample: false,
    locked: true,
    lastSeenAt: '2026-07-05T12:00:00.000Z',
    lastIp: null,
    userAgent: null,
    currentGroupId: null,
    currentPlaylistId: 'pl-1',
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

/** A settings card's save row, in the only shape the guard cares about. */
function CardStub({ dirty }: { dirty: boolean }): JSX.Element {
  return (
    <form>
      <input aria-label="Name" defaultValue="Lobby Screen" />
      <button type="submit" disabled={!dirty}>
        Save changes
      </button>
    </form>
  );
}

/** The Overview route's shape: real content, no form anywhere in it. */
function OverviewStub(): JSX.Element {
  return (
    <section>
      <h2>Now Playing</h2>
      <button type="button">Record screen</button>
    </section>
  );
}

/** Dispatches a real primary click so `defaultPrevented` is observable. */
function clickLink(el: Element): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  fireEvent(el, event);
  return event;
}

const DEFAULT_PATHNAME = '/screens/lobby-screen-a7k3/settings';

/**
 * The guard reads `window.location.pathname` (not the `usePathname` mock) to
 * decide whether a click is a re-click of the CURRENT section, and jsdom's
 * default is `/` — which matches no screen route, so that whole branch went
 * untested. `replaceState` is how jsdom lets a test move the URL.
 */
function setPathname(pathname: string): void {
  window.history.replaceState(null, '', pathname);
}

function renderShell(children: React.ReactNode): ReturnType<typeof render> {
  return render(
    <ScreenDetailSections screen={screenFixture()}>{children}</ScreenDetailSections>,
  );
}

describe('ScreenDetailSections — unsaved-changes guard', () => {
  beforeEach(() => {
    h.routerPush.mockClear();
    h.confirmCalls = [];
    h.confirmAnswer = true;
    // Also clears any sentinel left in `history.state` by the previous test.
    setPathname(DEFAULT_PATHNAME);
    // The guard drops its sentinel on teardown via `history.back()`. jsdom
    // applies that asynchronously and would fire a stray `popstate` into the
    // NEXT test, so it is stubbed suite-wide; the tests that care about history
    // movement assert on `history.go` instead.
    vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows no unsaved marker while every card is clean', () => {
    const { queryByTestId } = renderShell(<CardStub dirty={false} />);

    expect(queryByTestId('screen-settings-unsaved-badge')).toBeNull();
  });

  it('surfaces the unsaved marker beside the rail once a card is dirty', () => {
    const { getByTestId } = renderShell(<CardStub dirty />);

    const badge = getByTestId('screen-settings-unsaved-badge');
    expect(badge.textContent).toContain('Unsaved changes');
    // The marker must sit with the rail, not in the form column — it is a
    // warning about the control that discards the edit.
    expect(getByTestId('screen-detail-nav').parentElement?.contains(badge)).toBe(true);
  });

  it('raises the marker when a clean card turns dirty in place', async () => {
    const { getByTestId, queryByTestId, rerender } = render(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty={false} />
      </ScreenDetailSections>,
    );
    expect(queryByTestId('screen-settings-unsaved-badge')).toBeNull();

    // The `disabled` flip happens inside the CARD's render; the shell only
    // learns about it through the MutationObserver, hence the async wait.
    rerender(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty />
      </ScreenDetailSections>,
    );

    await waitFor(() => expect(getByTestId('screen-settings-unsaved-badge')).toBeTruthy());
  });

  it('lets rail navigation through untouched when nothing is dirty', () => {
    const { getByTestId } = renderShell(<CardStub dirty={false} />);

    const event = clickLink(getByTestId('screen-detail-nav-display'));

    expect(event.defaultPrevented).toBe(false);
    expect(h.confirmCalls).toHaveLength(0);
    expect(h.routerPush).not.toHaveBeenCalled();
  });

  it('cancels the rail click and confirms before discarding a dirty card', async () => {
    const { getByTestId } = renderShell(<CardStub dirty />);

    const event = clickLink(getByTestId('screen-detail-nav-display'));

    // Cancelling the native event is what stops next/link: its onClick bails on
    // `defaultPrevented` before routing.
    expect(event.defaultPrevented).toBe(true);
    expect(h.confirmCalls).toHaveLength(1);
    expect(h.confirmCalls[0]).toMatchObject({
      title: 'Discard unsaved changes?',
      body: "This section has changes you haven't saved yet. Leaving now discards them.",
      confirmLabel: 'Discard and leave',
      destructive: true,
    });

    // The navigation is re-issued by the guard, not by the link.
    await waitFor(() =>
      expect(h.routerPush).toHaveBeenCalledWith('/screens/lobby-screen-a7k3/settings/display'),
    );
  });

  it('guards the hop to Overview, which the merged rail put one click away', async () => {
    // Overview used to sit in a separate strip ABOVE the settings shell, so the
    // guard covered it only by virtue of listening on `document`. It is now a
    // sibling chip in the same rail — the likeliest exit of all — and losing it
    // would be the most visible regression of the merge.
    const { getByTestId } = renderShell(<CardStub dirty />);

    const event = clickLink(getByTestId('screen-detail-nav-overview'));

    expect(event.defaultPrevented).toBe(true);
    expect(h.confirmCalls).toHaveLength(1);
    await waitFor(() =>
      expect(h.routerPush).toHaveBeenCalledWith('/screens/lobby-screen-a7k3'),
    );
  });

  it('stays put when the operator declines to discard', async () => {
    h.confirmAnswer = false;
    const { getByTestId } = renderShell(<CardStub dirty />);

    const event = clickLink(getByTestId('screen-detail-nav-advanced'));

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(h.confirmCalls).toHaveLength(1));
    expect(h.routerPush).not.toHaveBeenCalled();
  });

  it('guards navigation that starts outside the rail', async () => {
    // The sidebar and the breadcrumbs live above this shell and destroy the
    // same edits — the document-level listener is what covers them, and this is
    // the regression test for that decision. A real `next/link` (mocked to a
    // plain anchor here, like every other link in this suite) rather than a raw
    // `<a>`, because next/link's own `defaultPrevented` bail-out is precisely
    // the mechanism the guard leans on.
    const { getByTestId } = render(
      <>
        <Link href="/screens" data-testid="outside-link">
          Screens
        </Link>
        <ScreenDetailSections screen={screenFixture()}>
          <CardStub dirty />
        </ScreenDetailSections>
      </>,
    );

    const event = clickLink(getByTestId('outside-link'));

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(h.routerPush).toHaveBeenCalledWith('/screens'));
  });

  it('lets a re-click of the ACTIVE section through when the URL carries a UUID', () => {
    // The rail's hrefs are built from `screen.slug` while the pathname may carry
    // the screen's UUID (ScreenIdPipe accepts either — screens.spec.ts navigates
    // by UUID on purpose). Raw `href === pathname` therefore missed on exactly
    // those URLs: clicking the chip you are already standing on prompted, and
    // "Discard and leave" then pushed the SLUG url, changing the `[id]` segment,
    // remounting the card and destroying the edit the prompt was protecting.
    // jsdom's default pathname is `/`, so this branch had no coverage at all.
    setPathname('/screens/3f2b7c1e-0a44-4f8e-9d21-8c5b6a0e11ff/settings');
    const { getByTestId } = renderShell(<CardStub dirty />);

    const event = clickLink(getByTestId('screen-detail-nav-general'));

    expect(event.defaultPrevented).toBe(false);
    expect(h.confirmCalls).toHaveLength(0);
    expect(h.routerPush).not.toHaveBeenCalled();
  });

  it('still guards a SIBLING section when the URL carries a UUID', () => {
    // The mirror of the case above: sub-path matching must not turn into "any
    // screen URL matches any other".
    setPathname('/screens/3f2b7c1e-0a44-4f8e-9d21-8c5b6a0e11ff/settings');
    const { getByTestId } = renderShell(<CardStub dirty />);

    const event = clickLink(getByTestId('screen-detail-nav-display'));

    expect(event.defaultPrevented).toBe(true);
    expect(h.confirmCalls).toHaveLength(1);
  });

  it('intercepts browser Back while a card is dirty', async () => {
    // Back is invisible to the other two arms: `beforeunload` does not fire for
    // an in-app history navigation and there is no anchor click to capture, so
    // before the popstate arm the browser back button discarded the edit with no
    // prompt at all — the one exit the guard was completely blind to.
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);

    const { rerender } = render(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty={false} />
      </ScreenDetailSections>,
    );
    expect(pushSpy).not.toHaveBeenCalled();

    rerender(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty />
      </ScreenDetailSections>,
    );

    // The sentinel entry is what makes the pop cancellable.
    await waitFor(() => expect(pushSpy).toHaveBeenCalled());

    window.dispatchEvent(new PopStateEvent('popstate'));

    await waitFor(() => expect(h.confirmCalls).toHaveLength(1));
    expect(h.confirmCalls[0]).toMatchObject({
      title: 'Discard unsaved changes?',
      confirmLabel: 'Discard and leave',
      destructive: true,
    });
    // -2: the re-pushed sentinel plus the entry the operator asked for.
    await waitFor(() => expect(goSpy).toHaveBeenCalledWith(-2));

    pushSpy.mockRestore();
    goSpy.mockRestore();
  });

  it('leaves history alone on Back when the operator declines', async () => {
    h.confirmAnswer = false;
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation(() => undefined);

    render(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty />
      </ScreenDetailSections>,
    );

    window.dispatchEvent(new PopStateEvent('popstate'));

    await waitFor(() => expect(h.confirmCalls).toHaveLength(1));
    expect(goSpy).not.toHaveBeenCalled();

    goSpy.mockRestore();
  });

  it('does not arm the history sentinel while every card is clean', () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');

    renderShell(<CardStub dirty={false} />);
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(pushSpy).not.toHaveBeenCalled();
    expect(h.confirmCalls).toHaveLength(0);

    pushSpy.mockRestore();
  });

  it('ignores modified clicks, which open a new tab and lose nothing', () => {
    const { getByTestId } = renderShell(<CardStub dirty />);

    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    fireEvent(getByTestId('screen-detail-nav-display'), event);

    expect(event.defaultPrevented).toBe(false);
    expect(h.confirmCalls).toHaveLength(0);
  });

  it('arms beforeunload only while a card is dirty', () => {
    const { rerender } = render(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty={false} />
      </ScreenDetailSections>,
    );

    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    rerender(
      <ScreenDetailSections screen={screenFixture()}>
        <CardStub dirty />
      </ScreenDetailSections>,
    );

    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('stays completely inert on Overview, which renders no form to probe', () => {
    // The guard now mounts on all four sections, so "no false prompts on
    // Overview" is load-bearing rather than incidental: the DOM probe, not the
    // mount boundary, is what scopes it.
    const { getByTestId, queryByTestId } = renderShell(<OverviewStub />);

    expect(queryByTestId('screen-settings-unsaved-badge')).toBeNull();

    const event = clickLink(getByTestId('screen-detail-nav-display'));
    expect(event.defaultPrevented).toBe(false);
    expect(h.confirmCalls).toHaveLength(0);

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });
});
