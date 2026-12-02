import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { DesignData } from '@vewport/shared-types';
import type { RenderOptions } from '@vewport/renderer';

const fixture = vi.hoisted(() => ({ options: { orgWidgetPlugins: [] } as RenderOptions, render: vi.fn((_data: DesignData, mount: HTMLElement, _options: RenderOptions) => {
  const stage = document.createElement('div'); mount.append(stage); return { stage, dispose: vi.fn() };
}) }));
vi.mock('@/hooks/usePreviewWidgetOptions', () => ({ usePreviewWidgetOptions: () => fixture.options }));
vi.mock('@vewport/renderer', () => ({ renderDesignToDOM: fixture.render }));
vi.mock('@vewport/animation-engine', () => ({ AnimationCategory: { ENTRANCE: 'entrance' }, playDesignAnimations: async () => undefined, playEmphasisLoop: () => () => undefined }));
vi.mock('@/components/shared/dialog', () => ({
  Dialog: ({ open, children }: React.PropsWithChildren<{ open: boolean }>) => open ? <div>{children}</div> : null,
  DialogContent: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogHeader: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  DialogTitle: ({ children }: React.PropsWithChildren) => <h2>{children}</h2>,
  DialogDescription: ({ children }: React.PropsWithChildren) => <p>{children}</p>,
}));
import { DesignPreviewModal } from '../DesignPreviewModal';

const data: DesignData = { version: 1, width: 300, height: 200, backgroundColor: 'white', canvasJSON: { objects: [] }, layerConfig: [], animationConfig: {}, metadata: { lastModified: '2026-11-01', engineVersion: 'fixture' } };
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); fixture.options = { orgWidgetPlugins: [] }; });
describe('DesignPreviewModal scoped widgets', () => {
  it('passes the explicit scoped catalogue to the real renderer seam and disposes it on close', async () => {
    const { rerender } = render(<DesignPreviewModal open onOpenChange={() => undefined} getDesignData={() => data} />);
    await waitFor(() => expect(fixture.render).toHaveBeenCalledTimes(1));
    expect(fixture.render.mock.calls[0]![2].orgWidgetPlugins).toEqual([]);
    const handle = fixture.render.mock.results[0]!.value;
    rerender(<DesignPreviewModal open={false} onOpenChange={() => undefined} getDesignData={() => data} />);
    expect(handle.dispose).toHaveBeenCalledTimes(1);
  });

  it('replaces the mounted preview when its scoped options change', async () => {
    const props = { open: true, onOpenChange: () => undefined, getDesignData: () => data };
    const { rerender } = render(<DesignPreviewModal {...props} />);
    await waitFor(() => expect(fixture.render).toHaveBeenCalledTimes(1));
    const first = fixture.render.mock.results[0]!.value;
    fixture.options = { orgWidgetPlugins: [], widgetsApiBaseUrl: 'https://fixture.invalid/v1' };
    rerender(<DesignPreviewModal {...props} />);
    await waitFor(() => expect(fixture.render).toHaveBeenCalledTimes(2));
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(fixture.render.mock.calls[1]![2].widgetsApiBaseUrl).toBe('https://fixture.invalid/v1');
  });

  it('shows a canvas error without mounting plugin code when the editor is unavailable', () => {
    render(<DesignPreviewModal open onOpenChange={() => undefined} getDesignData={() => null} />);
    expect(screen.getByText('The designer canvas is not ready yet.')).toBeTruthy();
    expect(fixture.render).not.toHaveBeenCalled();
  });

  it('signals review readiness only after font loading and painted frames', async () => {
    let finishFonts: (() => void) | undefined;
    const loaded = new Promise<void>(resolve => { finishFonts = resolve; });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: loaded } });
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const ready = vi.fn();
    render(<DesignPreviewModal open onOpenChange={() => undefined} getDesignData={() => data} onReady={ready} />);
    await waitFor(() => expect(fixture.render).toHaveBeenCalledTimes(1));
    expect(ready).not.toHaveBeenCalled();
    finishFonts?.();
    await waitFor(() => expect(frames).toHaveLength(1));
    frames.shift()?.(0);
    expect(ready).not.toHaveBeenCalled();
    frames.shift()?.(16);
    await waitFor(() => expect(ready).toHaveBeenCalledTimes(1));
  });

  it('does not signal a closed review when pending fonts finish', async () => {
    let finishFonts: (() => void) | undefined;
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise<void>(resolve => { finishFonts = resolve; }) } });
    const ready = vi.fn();
    const props = { onOpenChange: () => undefined, getDesignData: () => data, onReady: ready };
    const { rerender } = render(<DesignPreviewModal open {...props} />);
    await waitFor(() => expect(fixture.render).toHaveBeenCalledTimes(1));
    rerender(<DesignPreviewModal open={false} {...props} />);
    finishFonts?.();
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();
  });
});
