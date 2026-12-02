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
import type { Design } from '@vewport/shared-types';

/**
 * RTL coverage for the shared per-item `DesignActionsMenu` (D4):
 *
 *   1. The kebab opens a menu with "Save as template" and a
 *      tone-error-styled Delete item.
 *   2. "Save as template" mounts the EXISTING `CreateTemplateDialog`
 *      pre-seeded with this design via `initialDesignId` (the prop was
 *      built for exactly this entry point).
 *   3. Phase 4 #3 (ADR 191): Delete is now undoable instead of confirm-
 *      gated — the row is patched out of every cached status-tab list
 *      query immediately (`patchQueriesByPrefix`), a 6s toast offers
 *      Undo, and `useDeleteDesign().mutateAsync` only fires once the
 *      window lapses (see the component's header comment). This suite
 *      drives the real `useUndoableAction` hook (fake timers stand in for
 *      the 6s window; `notify.undoable`'s captured `action.onClick` stands
 *      in for clicking the toast's Undo button), matching
 *      `CompositionActionsMenu.test.tsx`'s approach for the same pattern.
 *      `patchQueriesByPrefix`/`restoreOptimisticSnapshot` themselves are
 *      mocked here — their cross-filter-tuple cache behaviour is proven
 *      once, at the hook level, by `useMedia.test.ts` and
 *      `useOptimisticListMutation.test.ts`.
 *
 * The menu is the SAME component `DesignCard` (Icons view) and
 * `DesignRow` (Details view) mount (Rule 14), so these behaviours are
 * covered once here for both consumers.
 */

// next-intl: echo "<ns>.<key>" so assertions can target stable keys, while
// interpolating the single value placeholders our copy uses.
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
}));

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

// auth store — just needs an activeOrgId for the query-key builder.
vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: { activeOrgId: string }) => T): T =>
    selector({ activeOrgId: 'org-1' }),
}));

const mutateAsyncMock = vi.fn();
vi.mock('@/hooks/useDesigns', () => ({
  useDeleteDesign: () => ({
    mutateAsync: mutateAsyncMock,
    isPending: false,
  }),
  designsKeys: {
    all: (orgId: string | null) => ['designs', orgId] as const,
    listAll: (orgId: string | null) => ['designs', orgId, 'list'] as const,
  },
}));

// The prefix-match optimistic helpers themselves are unit-tested elsewhere
// (`useOptimisticListMutation.test.ts`, `useMedia.test.ts`); here we only
// assert the WIRING — that the component calls them with the right prefix
// and vars, and threads the returned snapshot into restore.
const SNAPSHOT = Symbol('snapshot');
const patchQueriesByPrefixMock = vi.fn().mockReturnValue(SNAPSHOT);
const restoreOptimisticSnapshotMock = vi.fn();
vi.mock('@/hooks/useOptimisticListMutation', () => ({
  patchQueriesByPrefix: (...args: unknown[]) => patchQueriesByPrefixMock(...args),
  restoreOptimisticSnapshot: (...args: unknown[]) => restoreOptimisticSnapshotMock(...args),
  removeFromInfinitePages: vi.fn(),
}));

// TanStack Query — only `invalidateQueries` is consumed here.
const invalidateQueries = vi.fn();
const queryClientStub = { invalidateQueries };
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => queryClientStub,
}));

// Stub the real dialog — its behaviour (design picker, POST /v1/templates)
// is owned by its own module; here we only assert the WIRING: it mounts
// with this design pre-selected.
interface DialogStubProps {
  initialDesignId?: string;
  onClose: () => void;
  onCreated: (tpl: { name: string }) => void;
}
const dialogPropsSpy = vi.fn();
vi.mock('@/components/templates/CreateTemplateDialog', () => ({
  CreateTemplateDialog: (props: DialogStubProps): JSX.Element => {
    dialogPropsSpy(props);
    return (
      <div
        data-testid="create-template-dialog-stub"
        data-initial-design-id={props.initialDesignId}
      />
    );
  },
}));

// eslint-disable-next-line import/first
import { DesignActionsMenu } from '../DesignActionsMenu';

function design(overrides: Partial<Design> = {}): Design {
  return {
    id: 'design-1',
    name: 'Lobby menu board',
    ...overrides,
  } as Design;
}

/** The Undo button's onClick from the most recent `notify.undoable(...)` call. */
function lastUndoOnClick(): () => void {
  const call = notifyUndoable.mock.calls.at(-1) as
    | [string, { action: { onClick: () => void } }]
    | undefined;
  if (!call) throw new Error('notify.undoable was not called');
  return call[1].action.onClick;
}

function openMenu(): void {
  fireEvent.click(screen.getByTestId('design-card-menu-button'));
}

describe('DesignActionsMenu', () => {
  beforeEach(() => {
    mutateAsyncMock.mockReset().mockResolvedValue(undefined);
    toastSuccess.mockReset();
    toastError.mockReset();
    notifyUndoable.mockReset();
    patchQueriesByPrefixMock.mockClear().mockReturnValue(SNAPSHOT);
    restoreOptimisticSnapshotMock.mockReset();
    invalidateQueries.mockReset();
    dialogPropsSpy.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('opens the menu with Save-as-template and a tone-error-styled Delete item', () => {
    const { getByTestId } = render(<DesignActionsMenu design={design()} />);

    const kebab = getByTestId('design-card-menu-button');
    expect(kebab.getAttribute('aria-label')).toBe(
      'designs.menu.aria(name=Lobby menu board)',
    );
    fireEvent.click(kebab);

    expect(getByTestId('design-card-save-template').textContent).toContain(
      'saveAsTemplate',
    );
    const deleteItem = getByTestId('design-card-delete');
    // Destructive menu items carry the semantic tone-error pair.
    expect(deleteItem.className).toContain('var(--tone-error-fg)');
    expect(deleteItem.className).toContain('var(--tone-error-bg)');
  });

  it('opens CreateTemplateDialog pre-seeded with initialDesignId', () => {
    const { getByTestId } = render(<DesignActionsMenu design={design()} />);

    fireEvent.click(getByTestId('design-card-menu-button'));
    fireEvent.click(getByTestId('design-card-save-template'));

    const stub = getByTestId('create-template-dialog-stub');
    expect(stub.getAttribute('data-initial-design-id')).toBe('design-1');
    expect(dialogPropsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ initialDesignId: 'design-1' }),
    );
  });

  it('patches every cached status-tab list (optimistic apply) and shows the undo toast on delete click', () => {
    render(<DesignActionsMenu design={design()} />);
    openMenu();
    fireEvent.click(screen.getByTestId('design-card-delete'));

    expect(patchQueriesByPrefixMock).toHaveBeenCalledWith(
      queryClientStub,
      ['designs', 'org-1', 'list'],
      expect.any(Function),
      'design-1',
    );
    expect(notifyUndoable).toHaveBeenCalledTimes(1);
    // The real DELETE has not fired yet — it waits behind the undo window.
    expect(mutateAsyncMock).not.toHaveBeenCalled();
  });

  it('commits the delete once the undo window lapses', async () => {
    vi.useFakeTimers();
    render(<DesignActionsMenu design={design()} />);
    openMenu();
    fireEvent.click(screen.getByTestId('design-card-delete'));

    await vi.advanceTimersByTimeAsync(6000);

    expect(mutateAsyncMock).toHaveBeenCalledWith('design-1');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('clicking Undo restores the snapshot and never calls delete', async () => {
    vi.useFakeTimers();
    render(<DesignActionsMenu design={design()} />);
    openMenu();
    fireEvent.click(screen.getByTestId('design-card-delete'));

    lastUndoOnClick()();
    expect(restoreOptimisticSnapshotMock).toHaveBeenCalledWith(
      queryClientStub,
      SNAPSHOT,
    );

    await vi.advanceTimersByTimeAsync(6000);
    expect(mutateAsyncMock).not.toHaveBeenCalled();
  });

  it('on a delayed delete failure, notifies and reconciles from server truth', async () => {
    vi.useFakeTimers();
    mutateAsyncMock.mockRejectedValue(new Error('network error'));
    render(<DesignActionsMenu design={design()} />);
    openMenu();
    fireEvent.click(screen.getByTestId('design-card-delete'));

    await vi.advanceTimersByTimeAsync(6000);

    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError.mock.calls[0]![0]).toContain('deleteRestoreFailed');
    // onCommitError re-invalidates the cluster root — restoreOptimisticSnapshot
    // is NOT called on a delayed failure (the hook's own error path is a
    // no-op by design; see `useDeleteDesign`'s header comment).
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['designs', 'org-1'],
    });
  });
});
