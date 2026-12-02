import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Design } from '@vewport/shared-types';
import { useAutoSave } from '../useAutoSave';
import { useDesignerStore } from '@/stores/designerStore';
import { saveCanvas } from '@/lib/designs-api';

vi.mock('@/lib/designs-api', () => ({
  saveCanvas: vi.fn(),
}));

vi.mock('@/lib/env', () => ({
  env: { apiBaseUrl: 'http://api.test/v1' },
}));

vi.mock('@/stores/authStore', () => ({
  getAuthSnapshot: () => ({
    accessToken: 'test-token',
    activeOrgId: 'org-1',
  }),
}));

type EngineHandler = () => void;

interface MockEngine {
  on: (event: string, cb: EngineHandler) => void;
  off: (event: string, cb: EngineHandler) => void;
  serialize: () => unknown;
}

let mockEngine: MockEngine | null = null;

vi.mock('@/components/designer/DesignerEngineContext', () => ({
  useDesignEngine: () => mockEngine,
}));

function makeEngine(handlers: Map<string, EngineHandler>): MockEngine {
  return {
    on: (event, cb) => {
      handlers.set(event, cb);
    },
    off: () => undefined,
    serialize: () => ({ version: 3, canvasJSON: { objects: [] } }),
  };
}

const savedDesign = { id: 'd-1', currentVersion: 2 } as Design;

describe('useAutoSave — hydrationFailed guard', () => {
  let handlers: Map<string, EngineHandler>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    handlers = new Map();
    mockEngine = makeEngine(handlers);
    vi.mocked(saveCanvas).mockReset();
    vi.mocked(saveCanvas).mockResolvedValue(savedDesign);
    fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    act(() => {
      useDesignerStore.getState().resetForNewDesign('d-1');
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    mockEngine = null;
  });

  it('saves normally when hydration succeeded (control)', async () => {
    renderHook(() => useAutoSave('d-1'));

    act(() => {
      handlers.get('canvas:modified')?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });

    expect(saveCanvas).toHaveBeenCalledTimes(1);
  });

  it('does not schedule a save from canvas:modified after a failed hydration', async () => {
    act(() => {
      useDesignerStore.getState().setHydrationFailed(true);
    });
    renderHook(() => useAutoSave('d-1'));

    act(() => {
      handlers.get('canvas:modified')?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(saveCanvas).not.toHaveBeenCalled();
  });

  it('blocks saveNow()/Ctrl+S after a failed hydration', async () => {
    act(() => {
      useDesignerStore.getState().setHydrationFailed(true);
    });
    const { result } = renderHook(() => useAutoSave('d-1'));

    await act(async () => {
      await result.current.saveNow();
    });

    expect(saveCanvas).not.toHaveBeenCalled();
    // The status must not flip to "saving" — the guard returns before any
    // state churn, leaving the idle status untouched.
    expect(useDesignerStore.getState().autoSaveStatus.kind).toBe('idle');
  });

  it('blocks the pagehide keepalive flush after a failed hydration', () => {
    act(() => {
      useDesignerStore.getState().setHydrationFailed(true);
      useDesignerStore.getState().markDirty(true);
    });
    renderHook(() => useAutoSave('d-1'));

    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still flushes on pagehide when hydration succeeded (control)', () => {
    act(() => {
      useDesignerStore.getState().markDirty(true);
    });
    renderHook(() => useAutoSave('d-1'));

    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/v1/designs/d-1/canvas');
    expect(init.keepalive).toBe(true);
  });
});
