import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

const notifyErrorMock = vi.fn();
const notifyUndoableMock = vi.fn();

vi.mock('@/lib/notify', () => ({
  notify: {
    error: (...args: unknown[]) => notifyErrorMock(...args),
    undoable: (...args: unknown[]) => notifyUndoableMock(...args),
  },
}));

// eslint-disable-next-line import/first
import { useUndoableAction, type UndoableActionInput } from '../useUndoableAction';

/** Pulls the Undo button's onClick out of the last `notify.undoable(...)` call. */
function lastUndoOnClick(): () => void {
  const call = notifyUndoableMock.mock.calls.at(-1) as
    | [unknown, { action: { onClick: () => void } }]
    | undefined;
  if (!call) throw new Error('notify.undoable was not called');
  return call[1].action.onClick;
}

function baseInput(overrides: Partial<UndoableActionInput> = {}): UndoableActionInput {
  return {
    id: 'row-1',
    apply: vi.fn(),
    commit: vi.fn().mockResolvedValue(undefined),
    restore: vi.fn(),
    message: 'Row deleted',
    undoLabel: 'Undo',
    errorMessage: 'Delete failed',
    ...overrides,
  };
}

describe('useUndoableAction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    notifyErrorMock.mockReset();
    notifyUndoableMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('applies optimistically and shows the undo toast synchronously', () => {
    const { result } = renderHook(() => useUndoableAction());
    const input = baseInput();

    result.current.run(input);

    expect(input.apply).toHaveBeenCalledTimes(1);
    expect(notifyUndoableMock).toHaveBeenCalledTimes(1);
    expect(input.commit).not.toHaveBeenCalled();
  });

  it('undo restores without firing commit, even after the window would have expired', () => {
    const { result } = renderHook(() => useUndoableAction());
    const input = baseInput();

    result.current.run(input);
    lastUndoOnClick()();

    expect(input.restore).toHaveBeenCalledTimes(1);

    // Advance well past the default 6s window — commit must never fire for
    // a row the operator already undid.
    vi.advanceTimersByTime(10_000);
    expect(input.commit).not.toHaveBeenCalled();
  });

  it('expiry fires commit exactly once', () => {
    const { result } = renderHook(() => useUndoableAction());
    const input = baseInput();

    result.current.run(input);
    vi.advanceTimersByTime(6000);

    expect(input.commit).toHaveBeenCalledTimes(1);

    // A second click on an already-expired toast's (stale) undo button, or
    // any other late flush, must not double-commit.
    lastUndoOnClick()();
    vi.advanceTimersByTime(10_000);
    expect(input.commit).toHaveBeenCalledTimes(1);
    expect(input.restore).not.toHaveBeenCalled();
  });

  it('flushes (commits) a still-pending row on unmount instead of dropping it', () => {
    const { result, unmount } = renderHook(() => useUndoableAction());
    const input = baseInput();

    result.current.run(input);
    expect(input.commit).not.toHaveBeenCalled();

    unmount();

    expect(input.commit).toHaveBeenCalledTimes(1);
    expect(input.restore).not.toHaveBeenCalled();
  });

  it('flushes every pending row on beforeunload', () => {
    const { result } = renderHook(() => useUndoableAction());
    const first = baseInput({ id: 'row-1' });
    const second = baseInput({ id: 'row-2' });

    result.current.run(first);
    result.current.run(second);

    window.dispatchEvent(new Event('beforeunload'));

    expect(first.commit).toHaveBeenCalledTimes(1);
    expect(second.commit).toHaveBeenCalledTimes(1);
  });

  it('queues pending undos independently, keyed by id', () => {
    const { result } = renderHook(() => useUndoableAction());
    const first = baseInput({ id: 'row-1' });
    const second = baseInput({ id: 'row-2' });

    result.current.run(first);
    result.current.run(second);
    // Undo only the first row.
    notifyUndoableMock.mock.calls[0]![1].action.onClick();

    vi.advanceTimersByTime(6000);

    expect(first.restore).toHaveBeenCalledTimes(1);
    expect(first.commit).not.toHaveBeenCalled();
    expect(second.restore).not.toHaveBeenCalled();
    expect(second.commit).toHaveBeenCalledTimes(1);
  });

  it('re-running the same id flushes the stale pending entry first', () => {
    const { result } = renderHook(() => useUndoableAction());
    const firstDelete = baseInput({ id: 'row-1' });
    const secondDelete = baseInput({ id: 'row-1' });

    result.current.run(firstDelete);
    // A second delete of the SAME row (e.g. a fast double-click reaching a
    // fresh row rendered in the same slot) before the first's window lapses.
    result.current.run(secondDelete);

    // The stale entry must have committed immediately, not restored.
    expect(firstDelete.commit).toHaveBeenCalledTimes(1);
    expect(firstDelete.restore).not.toHaveBeenCalled();

    vi.advanceTimersByTime(6000);
    expect(secondDelete.commit).toHaveBeenCalledTimes(1);
  });

  it('on commit failure, notifies the error and calls onCommitError', async () => {
    const onCommitError = vi.fn();
    const { result } = renderHook(() => useUndoableAction());
    const error = new Error('network down');
    const input = baseInput({
      commit: vi.fn().mockRejectedValue(error),
      onCommitError,
    });

    result.current.run(input);
    vi.advanceTimersByTime(6000);
    // Let the rejected commit() promise's .catch() microtask run.
    await vi.waitFor(() => expect(notifyErrorMock).toHaveBeenCalledTimes(1));

    expect(notifyErrorMock).toHaveBeenCalledWith('Delete failed');
    expect(onCommitError).toHaveBeenCalledWith(error);
  });

  it('respects a custom durationMs', () => {
    const { result } = renderHook(() => useUndoableAction());
    const input = baseInput({ durationMs: 2000 });

    result.current.run(input);
    vi.advanceTimersByTime(1999);
    expect(input.commit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(input.commit).toHaveBeenCalledTimes(1);
  });
});
