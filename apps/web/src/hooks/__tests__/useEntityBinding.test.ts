import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import type { EditorEntityUpdate } from '@vewport/shared-types';

const toastMock = vi.fn();

// The hook calls the plain/unstyled `notify.message` (sonner's bare toast()
// equivalent — see lib/notify.ts).
vi.mock('@/lib/notify', () => ({
  notify: {
    message: (...args: unknown[]) => toastMock(...args),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

// Deterministic translation: echo `ns.key` plus any ICU values so we can
// assert which message fired and the interpolated name/entity.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, values?: Record<string, string>): string =>
      `${ns}.${key}` + (values ? ` ${JSON.stringify(values)}` : ''),
}));

// eslint-disable-next-line import/first
import { useEntityBinding } from '../useEntityBinding';
// eslint-disable-next-line import/first
import { useEditorPresenceStore } from '@/stores/editorPresenceStore';
// eslint-disable-next-line import/first
import { useAuthStore } from '@/stores/authStore';

function setCurrentUser(id: string | null): void {
  useAuthStore.setState({
    user: id === null ? null : ({ id } as never),
  } as never);
}

function emit(overrides: Partial<EditorEntityUpdate> = {}): void {
  useEditorPresenceStore.getState().applyUpdate({
    kind: overrides.kind ?? 'design',
    id: overrides.id ?? 'design-1',
    // Respect an explicit `actor: null` (system-authored); only default when absent.
    actor: 'actor' in overrides ? (overrides.actor ?? null) : { userId: 'other-user', name: 'Bob' },
    at: overrides.at ?? '2026-05-30T12:00:00.000Z',
  });
}

describe('useEntityBinding', () => {
  beforeEach(() => {
    toastMock.mockClear();
    useEditorPresenceStore.getState().clearAll();
    setCurrentUser('me');
  });
  afterEach(() => {
    cleanup();
  });

  it('treats the first observed value as a seed (no toast, no callback)', () => {
    emit({ at: '2026-05-30T12:00:00.000Z' });
    const onExternalUpdate = vi.fn();
    renderHook(() => useEntityBinding('design', 'design-1', { onExternalUpdate }));
    expect(toastMock).not.toHaveBeenCalled();
    expect(onExternalUpdate).not.toHaveBeenCalled();
  });

  it('toasts + fires callback on a newer foreign update after the seed', () => {
    emit({ at: '2026-05-30T12:00:00.000Z' });
    const onExternalUpdate = vi.fn();
    const { rerender } = renderHook(() =>
      useEntityBinding('design', 'design-1', { onExternalUpdate, entityName: 'Hero' }),
    );
    emit({ at: '2026-05-30T12:00:05.000Z', actor: { userId: 'other-user', name: 'Bob' } });
    rerender();
    expect(onExternalUpdate).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledTimes(1);
    const msg = toastMock.mock.calls[0]?.[0] as string;
    expect(msg).toContain('compositions.editor.editorPresence.designUpdated');
    expect(msg).toContain('Bob');
    expect(msg).toContain('Hero');
  });

  it('refreshes self-authored cross-tab updates silently (callback, no toast)', () => {
    emit({ at: '2026-05-30T12:00:00.000Z' });
    const onExternalUpdate = vi.fn();
    const { rerender } = renderHook(() =>
      useEntityBinding('design', 'design-1', { onExternalUpdate }),
    );
    // Same userId = the current user editing this design in another tab. The
    // preview must still re-resolve, but we do NOT nag the user about their
    // own change.
    emit({ at: '2026-05-30T12:00:05.000Z', actor: { userId: 'me', name: 'Me' } });
    rerender();
    expect(onExternalUpdate).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('refreshes system/null-actor updates without toasting', () => {
    emit({ at: '2026-05-30T12:00:00.000Z' });
    const onExternalUpdate = vi.fn();
    const { rerender } = renderHook(() =>
      useEntityBinding('design', 'design-1', { onExternalUpdate }),
    );
    // Unattributable (worker/system) change: refresh, but no toast.
    emit({ at: '2026-05-30T12:00:05.000Z', actor: null });
    rerender();
    expect(onExternalUpdate).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('ignores an older / equal-timestamp update', () => {
    emit({ at: '2026-05-30T12:00:05.000Z' });
    const onExternalUpdate = vi.fn();
    const { rerender } = renderHook(() =>
      useEntityBinding('design', 'design-1', { onExternalUpdate }),
    );
    // Store drops the older one anyway; even if delivered, the hook gates on `at`.
    emit({ at: '2026-05-30T12:00:05.000Z', actor: { userId: 'other-user', name: 'Dup' } });
    rerender();
    expect(toastMock).not.toHaveBeenCalled();
    expect(onExternalUpdate).not.toHaveBeenCalled();
  });

  it('does nothing when id is null', () => {
    emit({ at: '2026-05-30T12:00:05.000Z' });
    const onExternalUpdate = vi.fn();
    renderHook(() => useEntityBinding('design', null, { onExternalUpdate }));
    expect(toastMock).not.toHaveBeenCalled();
    expect(onExternalUpdate).not.toHaveBeenCalled();
  });

  it('uses the generic kind label for the entity when entityName is absent', () => {
    // Seed a composition entity.
    emit({ kind: 'composition', id: 'comp-1', at: '2026-05-30T12:00:00.000Z' });
    const { rerender } = renderHook(() => useEntityBinding('composition', 'comp-1'));
    // Newer foreign update, no entityName provided → entity label falls back to
    // the generic kind string.
    emit({
      kind: 'composition',
      id: 'comp-1',
      at: '2026-05-30T12:00:09.000Z',
      actor: { userId: 'other-user', name: 'Bob' },
    });
    rerender();
    expect(toastMock).toHaveBeenCalledTimes(1);
    const msg = toastMock.mock.calls[0]?.[0] as string;
    expect(msg).toContain('compositions.editor.editorPresence.compositionUpdated');
    expect(msg).toContain('Bob');
    expect(msg).toContain('compositions.editor.editorPresence.kind.composition');
  });
});
