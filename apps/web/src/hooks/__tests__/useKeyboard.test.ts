import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { cleanup, renderHook as rtlRenderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { DesignEngine } from '@vewport/design-engine';
import { ElementType } from '@vewport/shared-types';
import { useKeyboard } from '../useKeyboard';
import { useDesignerStore } from '@/stores/designerStore';
import enMessages from '../../../messages/en.json';

/**
 * renderHook under the en-locale i18n provider — useKeyboard now calls
 * useTranslations for its toast copy, so the hook needs intl context.
 * (.ts file → build the provider with createElement instead of JSX.)
 */
function renderHook<T>(callback: () => T) {
  return rtlRenderHook(callback, {
    wrapper: ({ children }: { children: React.ReactNode }) =>
      // eslint-disable-next-line react/no-children-prop -- .ts test builds the provider via createElement (no JSX); NextIntlClientProvider requires `children` in its props type, so it must be passed in the props object.
      React.createElement(NextIntlClientProvider, {
        locale: 'en',
        messages: enMessages,
        children,
      }),
  });
}

type Fn = ReturnType<typeof vi.fn>;
interface MockEngine {
  undo: Fn;
  redo: Fn;
  selectAll: Fn;
  deselectAll: Fn;
  removeElement: Fn;
  duplicateElement: Fn;
  groupSelected: Fn;
  ungroupSelected: Fn;
  flushHistory: Fn;
  serialize: Fn;
  getZoom: Fn;
  setZoom: Fn;
  zoomToFit: Fn;
  bringForward: Fn;
  bringToFront: Fn;
  sendBackward: Fn;
  sendToBack: Fn;
  updateElementProperties: Fn;
  getElement: Fn;
  addElement: Fn;
  selectElement: Fn;
  getCanvasSize: Fn;
  getElementPreviewBounds: Fn;
  copyStyleFromSelection: Fn;
  pasteStyleToSelection: Fn;
}

function makeEngine(): MockEngine {
  return {
    undo: vi.fn(),
    redo: vi.fn(),
    selectAll: vi.fn(),
    deselectAll: vi.fn(),
    removeElement: vi.fn(),
    duplicateElement: vi.fn().mockReturnValue('new-id'),
    groupSelected: vi.fn().mockReturnValue('group-id'),
    ungroupSelected: vi.fn(),
    flushHistory: vi.fn(),
    serialize: vi.fn(),
    getZoom: vi.fn().mockReturnValue(1),
    setZoom: vi.fn(),
    zoomToFit: vi.fn(),
    bringForward: vi.fn(),
    bringToFront: vi.fn(),
    sendBackward: vi.fn(),
    sendToBack: vi.fn(),
    updateElementProperties: vi.fn(),
    getElement: vi.fn().mockReturnValue({ left: 100, top: 100 }),
    addElement: vi.fn().mockReturnValue('inserted-id'),
    selectElement: vi.fn(),
    getCanvasSize: vi.fn().mockReturnValue({ width: 1920, height: 1080 }),
    getElementPreviewBounds: vi.fn().mockReturnValue(null),
    copyStyleFromSelection: vi.fn().mockReturnValue(true),
    pasteStyleToSelection: vi.fn().mockReturnValue(true),
  };
}

function fireKey(opts: Partial<KeyboardEventInit> & { key: string }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ctrlKey: false,
    shiftKey: false,
    ...opts,
  });
  window.dispatchEvent(event);
  return event;
}

describe('useKeyboard', () => {
  let engine: MockEngine;

  beforeEach(() => {
    engine = makeEngine();
    useDesignerStore.getState().resetForNewDesign(null);
  });

  afterEach(() => {
    // Unmount any rendered hooks so their effect cleanups detach the
    // keydown listener before the next test registers a fresh one.
    // Without this, multiple attached listeners fire on every dispatch
    // which breaks toggle-semantics tests (e.g. the spacebar shortcut).
    cleanup();
    vi.restoreAllMocks();
  });

  it('Ctrl+Z calls engine.undo', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'z', ctrlKey: true });
    expect(engine.undo).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+Shift+Z calls engine.redo', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'Z', ctrlKey: true, shiftKey: true });
    expect(engine.redo).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+A calls selectAll', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'a', ctrlKey: true });
    expect(engine.selectAll).toHaveBeenCalled();
  });

  it('Escape calls deselectAll', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'Escape' });
    expect(engine.deselectAll).toHaveBeenCalled();
  });

  it('Delete removes all selected elements', () => {
    useDesignerStore.getState().setSelectedIds(['a', 'b']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'Delete' });
    expect(engine.removeElement).toHaveBeenCalledTimes(2);
  });

  it('Ctrl+D duplicates each selected element', () => {
    useDesignerStore.getState().setSelectedIds(['a', 'b']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'd', ctrlKey: true });
    expect(engine.duplicateElement).toHaveBeenCalledTimes(2);
  });

  it('Ctrl+S flushes history (serialization is delegated to save orchestrator)', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 's', ctrlKey: true });
    expect(engine.flushHistory).toHaveBeenCalled();
  });

  it('+ requests zoom-in through the viewport tween', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    const before = useDesignerStore.getState().zoomRequestSeq;
    fireKey({ key: '+' });
    const state = useDesignerStore.getState();
    expect(state.zoomRequestSeq).toBe(before + 1);
    expect(state.zoomRequest).toEqual({ kind: 'in' });
  });

  it('- requests zoom-out through the viewport tween', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    const before = useDesignerStore.getState().zoomRequestSeq;
    fireKey({ key: '-' });
    const state = useDesignerStore.getState();
    expect(state.zoomRequestSeq).toBe(before + 1);
    expect(state.zoomRequest).toEqual({ kind: 'out' });
  });

  it('T inserts a text element and selects it', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 't' });
    expect(engine.addElement).toHaveBeenCalledWith(
      ElementType.TEXT,
      expect.anything(),
    );
    expect(engine.selectElement).toHaveBeenCalledWith('inserted-id');
  });

  it('R / O / L insert shape elements', () => {
    for (const key of ['r', 'o', 'l']) {
      engine = makeEngine();
      const { unmount } = renderHook(() =>
        useKeyboard(engine as unknown as DesignEngine),
      );
      fireKey({ key });
      expect(engine.addElement).toHaveBeenCalledWith(
        ElementType.SHAPE,
        expect.anything(),
      );
      unmount();
    }
  });

  it('Ctrl+T does NOT insert (modifier reserved for the browser)', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 't', ctrlKey: true });
    expect(engine.addElement).not.toHaveBeenCalled();
  });

  it('Ctrl+0 requests zoom-to-fit through the viewport tween', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    const before = useDesignerStore.getState().zoomRequestSeq;
    fireKey({ key: '0', ctrlKey: true });
    const state = useDesignerStore.getState();
    expect(state.zoomRequestSeq).toBe(before + 1);
    expect(state.zoomRequest).toEqual({ kind: 'fit' });
  });

  it('Ctrl+] brings selected forward', () => {
    useDesignerStore.getState().setSelectedIds(['a']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: ']', ctrlKey: true });
    expect(engine.bringForward).toHaveBeenCalledWith('a');
  });

  it('Ctrl+Shift+[ sends selected to back', () => {
    useDesignerStore.getState().setSelectedIds(['a']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: '[', ctrlKey: true, shiftKey: true });
    expect(engine.sendToBack).toHaveBeenCalledWith('a');
  });

  it('Ctrl+G swallows phase-4 throw without crashing', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    expect(() => fireKey({ key: 'g', ctrlKey: true })).not.toThrow();
  });

  it('Arrow keys nudge selected by 1', () => {
    useDesignerStore.getState().setSelectedIds(['a']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'ArrowRight' });
    expect(engine.updateElementProperties).toHaveBeenCalledWith('a', {
      left: 101,
    });
  });

  it('Shift+Arrow nudges by 10', () => {
    useDesignerStore.getState().setSelectedIds(['a']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'ArrowDown', shiftKey: true });
    expect(engine.updateElementProperties).toHaveBeenCalledWith('a', {
      top: 110,
    });
  });

  it('does not fire when typing in an input', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    expect(engine.undo).not.toHaveBeenCalled();
    document.body.removeChild(input);
  });

  it('does not fire when typing in a contentEditable', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    document.body.appendChild(div);
    div.focus();
    const event = new KeyboardEvent('keydown', {
      key: 'z',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    div.dispatchEvent(event);
    expect(engine.undo).not.toHaveBeenCalled();
    document.body.removeChild(div);
  });

  it('Ctrl+C copies selected ids to clipboard', () => {
    useDesignerStore.getState().setSelectedIds(['a', 'b']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'c', ctrlKey: true });
    expect(useDesignerStore.getState().clipboard).toEqual(['a', 'b']);
  });

  it('Ctrl+V duplicates from clipboard', () => {
    useDesignerStore.getState().setClipboard(['src']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'v', ctrlKey: true });
    expect(engine.duplicateElement).toHaveBeenCalledWith('src');
  });

  it('Ctrl+Alt+C copies style (not the element clipboard)', () => {
    useDesignerStore.getState().setSelectedIds(['a']);
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'c', code: 'KeyC', ctrlKey: true, altKey: true });
    expect(engine.copyStyleFromSelection).toHaveBeenCalledTimes(1);
    // The plain element-clipboard must NOT also fire.
    expect(useDesignerStore.getState().clipboard).toEqual([]);
  });

  it('Ctrl+Alt+V pastes style', () => {
    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: 'v', code: 'KeyV', ctrlKey: true, altKey: true });
    expect(engine.pasteStyleToSelection).toHaveBeenCalledTimes(1);
    expect(engine.duplicateElement).not.toHaveBeenCalled();
  });

  // --- Session 6.4 Track B — spacebar toggles timeline playback ---

  it('Space when timelineOpen toggles isPlaying to true', () => {
    // Seed the store with an open timeline and paused playhead. We
    // don't need a real TimelineContext on the state for the shortcut
    // handler — it only reads `timelineOpen` + the playhead flag.
    useDesignerStore.setState({
      timelineOpen: true,
      timelinePlayhead: { time: 0, isPlaying: false, direction: 'forward' },
    });

    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: ' ', code: 'Space' });

    expect(useDesignerStore.getState().timelinePlayhead.isPlaying).toBe(true);
  });

  it('Space when timelineOpen=false does nothing', () => {
    useDesignerStore.setState({
      timelineOpen: false,
      timelinePlayhead: { time: 0, isPlaying: false, direction: 'forward' },
    });

    renderHook(() => useKeyboard(engine as unknown as DesignEngine));
    fireKey({ key: ' ', code: 'Space' });

    expect(useDesignerStore.getState().timelinePlayhead.isPlaying).toBe(false);
  });
});
