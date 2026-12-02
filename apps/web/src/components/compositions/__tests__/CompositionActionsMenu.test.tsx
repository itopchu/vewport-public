import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Composition } from '@vewport/shared-types';

/**
 * Phase 4 #3 (ADR 191): `CompositionActionsMenu`'s delete is now undoable
 * instead of confirm-gated (see the component's header comment). This
 * suite drives the real `useUndoableAction` hook rather than mocking it —
 * fake timers stand in for the 6s undo window, and `notify.undoable`'s
 * captured `action.onClick` stands in for clicking the toast's Undo
 * button, matching how the London-school TDD approach for
 * `useUndoableAction.test.ts` itself validates the same contract.
 */

// ── Mocks ──────────────────────────────────────────────────────────
// next-intl: echo "<ns>.<key>" so assertions can target stable keys,
// while interpolating the single value placeholders our copy uses.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const base = `${ns}.${key}`;
      if (!vars) return base;
      const parts = Object.entries(vars)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(',');
      return `${base}(${parts})`;
    },
  useLocale: (): string => 'en',
}));

// next/navigation router — capture push calls.
const pushSpy = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: (): { push: (href: string) => void } => ({ push: pushSpy }),
}));

// sonner-facade toasts, including the undo affordance.
const toastSuccess = vi.fn();
const toastError = vi.fn();
const notifyUndoable = vi.fn();
vi.mock('@/lib/notify', () => ({
  notify: {
    success: (msg: string) => toastSuccess(msg),
    error: (msg: string) => toastError(msg),
    undoable: (
      msg: string,
      opts: { action: { label: string; onClick: () => void } },
    ) => notifyUndoable(msg, opts),
  },
}));

// compositions-api — spies we drive per test.
const duplicateComposition = vi.fn();
const deleteComposition = vi.fn();
vi.mock('@/lib/compositions-api', () => ({
  duplicateComposition: (id: string) => duplicateComposition(id),
  deleteComposition: (id: string) => deleteComposition(id),
}));

// compositions store — capture mutations.
const upsertComposition = vi.fn();
const removeComposition = vi.fn();
interface StoreShape {
  upsertComposition: typeof upsertComposition;
  removeComposition: typeof removeComposition;
}
vi.mock('@/stores/compositionsStore', () => ({
  useCompositionsStore: <T,>(selector: (s: StoreShape) => T): T =>
    selector({ upsertComposition, removeComposition }),
}));

// auth store — just needs an activeOrgId for the query-key builder.
vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: { activeOrgId: string }) => T): T =>
    selector({ activeOrgId: 'org-1' }),
}));

// compositions query-key factory — only `.all` is consumed here.
vi.mock('@/hooks/useCompositions', () => ({
  compositionsKeys: {
    all: (orgId: string | null) => ['compositions', orgId] as const,
  },
}));

// workflow-progress store — capture the generation bump.
const bumpGeneration = vi.fn();
vi.mock('@/stores/workflowProgressStore', () => ({
  useWorkflowProgressStore: { getState: () => ({ bumpGeneration }) },
}));

// TanStack Query — only `invalidateQueries` is consumed here.
const invalidateQueries = vi.fn();
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries }),
}));

// eslint-disable-next-line import/first
import { CompositionActionsMenu } from '../CompositionActionsMenu';

const COMP: Composition = {
  id: 'comp-1',
  name: 'Lobby page',
} as unknown as Composition;

beforeEach(() => {
  // Fake timers are opted into per-test (not globally) — the duplicate flow
  // below has no undo window to advance, and mixing fake timers with
  // `vi.waitFor`/`await`ed promise microtasks racily resolves before the
  // handler's post-`await` continuation (`upsertComposition`, `router.push`)
  // has run. Only the delete/undo tests, which need to advance past the 6s
  // window, opt in.
  pushSpy.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  notifyUndoable.mockReset();
  duplicateComposition.mockReset();
  deleteComposition.mockReset();
  upsertComposition.mockReset();
  removeComposition.mockReset();
  bumpGeneration.mockReset();
  invalidateQueries.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function openMenu(): void {
  fireEvent.click(screen.getByTestId('composition-menu-button'));
}

/** The Undo button's onClick from the most recent `notify.undoable(...)` call. */
function lastUndoOnClick(): () => void {
  const call = notifyUndoable.mock.calls.at(-1) as
    | [string, { action: { onClick: () => void } }]
    | undefined;
  if (!call) throw new Error('notify.undoable was not called');
  return call[1].action.onClick;
}

describe('CompositionActionsMenu', () => {
  it('shows Duplicate + Delete items when opened', () => {
    render(<CompositionActionsMenu composition={COMP} />);
    expect(screen.queryByTestId('composition-menu')).toBeNull();
    openMenu();
    expect(screen.getByTestId('composition-menu-duplicate')).toBeTruthy();
    expect(screen.getByTestId('composition-menu-delete')).toBeTruthy();
  });

  it('duplicates, upserts the copy into the store, toasts, and navigates', async () => {
    const copy = { id: 'comp-2', name: 'Lobby page (copy)' } as Composition;
    duplicateComposition.mockResolvedValue(copy);
    render(<CompositionActionsMenu composition={COMP} />);
    openMenu();
    fireEvent.click(screen.getByTestId('composition-menu-duplicate'));

    // A real macrotask boundary (not `vi.waitFor`/RTL `waitFor`, whose first
    // synchronous check races the mock's OWN already-resolved promise
    // continuation) guarantees every pending microtask — including
    // `handleDuplicate`'s post-`await` continuation — has drained.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(duplicateComposition).toHaveBeenCalledWith('comp-1');
    expect(upsertComposition).toHaveBeenCalledWith(copy);
    expect(pushSpy).toHaveBeenCalledWith('/compositions/comp-2');
  });

  it('removes the row immediately (optimistic apply) and shows the undo toast on delete click', () => {
    render(<CompositionActionsMenu composition={COMP} />);
    openMenu();
    fireEvent.click(screen.getByTestId('composition-menu-delete'));

    expect(removeComposition).toHaveBeenCalledWith('comp-1');
    expect(notifyUndoable).toHaveBeenCalledTimes(1);
    // The real DELETE has not fired yet — it waits behind the undo window.
    expect(deleteComposition).not.toHaveBeenCalled();
  });

  it('commits the delete once the undo window lapses, bumping the workflow generation', async () => {
    vi.useFakeTimers();
    deleteComposition.mockResolvedValue(undefined);
    render(<CompositionActionsMenu composition={COMP} />);
    openMenu();
    fireEvent.click(screen.getByTestId('composition-menu-delete'));

    await vi.advanceTimersByTimeAsync(6000);

    expect(deleteComposition).toHaveBeenCalledWith('comp-1');
    expect(bumpGeneration).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['compositions', 'org-1'],
    });
    expect(toastError).not.toHaveBeenCalled();
  });

  it('clicking Undo restores the row and never calls delete', async () => {
    vi.useFakeTimers();
    render(<CompositionActionsMenu composition={COMP} />);
    openMenu();
    fireEvent.click(screen.getByTestId('composition-menu-delete'));

    lastUndoOnClick()();
    expect(upsertComposition).toHaveBeenCalledWith(COMP);

    await vi.advanceTimersByTimeAsync(6000);
    expect(deleteComposition).not.toHaveBeenCalled();
  });

  it('on a delayed delete failure (e.g. 409 in-use), notifies and restores the row', async () => {
    vi.useFakeTimers();
    deleteComposition.mockRejectedValue(new Error('COMPOSITION_IN_USE'));
    render(<CompositionActionsMenu composition={COMP} />);
    openMenu();
    fireEvent.click(screen.getByTestId('composition-menu-delete'));

    await vi.advanceTimersByTimeAsync(6000);

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0]![0]).toContain('deleteRestoreFailed');
    // onCommitError re-adds the row and reconciles from server truth.
    expect(upsertComposition).toHaveBeenCalledWith(COMP);
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['compositions', 'org-1'],
    });
  });
});
