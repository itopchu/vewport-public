import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ScreenOrientation, ScreenStatus, type Screen } from '@vewport/shared-types';
import * as React from 'react';
import { ScreenDetailProvider, useScreenDetail } from '../ScreenDetailProvider';

/**
 * Guards the provider's one real contract: the context value keeps its identity
 * across layout renders that change nothing a consumer reads.
 *
 * `[id]/layout.tsx` rebuilds `refreshScreen` / `openRegenerate` / `onDelete` on
 * every render (they sit below its early-return guards, where `useCallback` is
 * illegal). The provider absorbs that churn behind a live ref, so the tests
 * below assert both halves of that trade at once — a STABLE identity, and NO
 * stale closure. The staleness half is the one that would turn the delete
 * arm-then-confirm handshake into an infinite re-arm if the ref ever went cold.
 */

function screenFixture(overrides: Partial<Screen> = {}): Screen {
  return {
    id: '6f1e0c2a-0000-4000-8000-000000000001',
    organizationId: 'org-uuid-1',
    name: 'Lobby Screen',
    slug: 'lobby-a7k3',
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
    currentPlaylistId: null,
    emergencyOverrideUrl: null,
    metadata: {},
    createdAt: '2026-04-20T12:00:00.000Z',
    updatedAt: '2026-04-24T09:58:00.000Z',
    ...overrides,
  };
}

/** Records the context object it receives on every render. */
function Consumer({ seen }: { seen: unknown[] }): JSX.Element {
  const ctx = useScreenDetail();
  seen.push(ctx);
  return <button type="button" data-testid="consumer-delete" onClick={() => void ctx.onDelete()} />;
}

/**
 * Stands in for `[id]/layout.tsx`: local state the children never read
 * (`toggling`), plus handlers re-declared on every render exactly as the layout
 * declares them.
 */
function LayoutHarness({
  seen,
  deleteCalls,
}: {
  seen: unknown[];
  deleteCalls: boolean[];
}): JSX.Element {
  const [toggling, setToggling] = React.useState(false);
  const [deleteArmed, setDeleteArmed] = React.useState(false);

  const handleDelete = async (): Promise<void> => {
    // Reads `deleteArmed` from THIS render's closure — the exact shape of the
    // layout's arm-then-confirm handler.
    deleteCalls.push(deleteArmed);
    if (!deleteArmed) setDeleteArmed(true);
  };
  const handleRefreshScreen = (): void => {};

  return (
    <>
      <button
        type="button"
        data-testid="toggle-enabled"
        onClick={() => setToggling(!toggling)}
      />
      <ScreenDetailProvider
        screen={React.useMemo(() => screenFixture(), [])}
        orgSlug="acme"
        refreshScreen={handleRefreshScreen}
        openRegenerate={() => undefined}
        onDelete={handleDelete}
        deleteArmed={deleteArmed}
        deleting={false}
      >
        <Consumer seen={seen} />
      </ScreenDetailProvider>
    </>
  );
}

describe('ScreenDetailProvider', () => {
  afterEach(() => {
    cleanup();
  });

  it('keeps one context identity across layout renders consumers do not care about', () => {
    const seen: unknown[] = [];
    const view = render(<LayoutHarness seen={seen} deleteCalls={[]} />);

    fireEvent.click(view.getByTestId('toggle-enabled'));
    fireEvent.click(view.getByTestId('toggle-enabled'));

    // The layout re-rendered (and rebuilt all three handlers) twice. Without
    // the live ref the memo dep array would differ every time and `seen` would
    // hold three distinct objects.
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen).size).toBe(1);
  });

  it('still publishes a new context value when consumed state changes', () => {
    const seen: unknown[] = [];
    const view = render(<LayoutHarness seen={seen} deleteCalls={[]} />);
    const before = seen[seen.length - 1];

    // `deleteArmed` IS read by the danger-zone button, so arming it must break
    // the identity — stability is not allowed to swallow real state changes.
    fireEvent.click(view.getByTestId('consumer-delete'));

    expect(seen[seen.length - 1]).not.toBe(before);
  });

  it('routes calls to the newest closure, so arm-then-confirm still confirms', () => {
    const deleteCalls: boolean[] = [];
    const view = render(<LayoutHarness seen={[]} deleteCalls={deleteCalls} />);

    fireEvent.click(view.getByTestId('consumer-delete')); // arms
    fireEvent.click(view.getByTestId('consumer-delete')); // must CONFIRM

    // A stale ref would replay the first render's closure and report `false`
    // twice — the screen would re-arm forever and never delete.
    expect(deleteCalls).toEqual([false, true]);
  });
});
