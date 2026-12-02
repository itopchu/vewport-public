import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ElementType } from '@vewport/shared-types';
import type { ResolvedComposition } from '@vewport/shared-types';

/**
 * R-003 — a STANDALONE widget placement (a bare widget dropped directly onto a
 * composition: the signature queue / menu / room / bell boards) must render the
 * real per-element widget renderer, NOT a permanent "Widget unavailable" frame.
 *
 * The widget leaf renderer is mocked (its real behaviour is covered by the
 * per-widget specs) so we assert the COMPOSITION's wiring: it routes a bare
 * widget into `renderWidgetElement` with a full-bleed, screen-scaled box,
 * mounts the result, and disposes it on teardown (stopping any widget timers).
 */

const disposeWidgetElement = vi.fn();
const renderWidgetElement = vi.fn(
  (obj: { width?: number; height?: number; data?: { elementType?: string } }) => {
    const el = document.createElement('div');
    el.dataset['rendererType'] = 'widget';
    el.dataset['widgetType'] = String(obj.data?.elementType ?? '');
    return el;
  },
);

vi.mock('../../elements/widget', () => ({
  renderWidgetElement: (obj: unknown, _opts: unknown) => renderWidgetElement(obj as never),
  disposeWidgetElement: (el: HTMLElement) => disposeWidgetElement(el),
}));

import { renderCompositionToDOM } from '../render-composition';
import type { CompositionRenderHandle } from '../types';

const SCREEN = { width: 1920, height: 1080 };

function widgetPlacement(
  id: string,
  rect: { x: number; y: number; w: number; h: number; zIndex: number },
  widgetType: string,
): ResolvedComposition['placements'][number] {
  return {
    id,
    transform: rect,
    fitMode: 'contain',
    content: { kind: 'widget', widgetType, config: {} },
  } as ResolvedComposition['placements'][number];
}

describe('renderCompositionToDOM — standalone widget placement (R-003)', () => {
  let mount: HTMLElement;
  let handle: CompositionRenderHandle | null;

  beforeEach(() => {
    mount = document.createElement('div');
    document.body.appendChild(mount);
    handle = null;
    renderWidgetElement.mockClear();
    disposeWidgetElement.mockClear();
  });

  afterEach(() => {
    handle?.dispose();
    mount.remove();
    vi.clearAllMocks();
  });

  it('mounts a concrete widget (not a missing frame) for a known widget kind', () => {
    // Composition canvas 960×540 → screen 1920×1080 ⇒ scale 2.
    const composition: ResolvedComposition = {
      id: 'cW',
      name: 'Queue board',
      canvasW: 960,
      canvasH: 540,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        widgetPlacement(
          'queue',
          { x: 0, y: 0, w: 480, h: 540, zIndex: 0 },
          ElementType.WIDGET_QUEUE,
        ),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});

    const cell = mount.querySelector<HTMLElement>(
      '[data-sc-role="composition-placement"]',
    );
    expect(cell).not.toBeNull();
    // The widget mounted as a concrete element — NOT the grey missing frame.
    expect(cell!.querySelector('[data-renderer-type="widget"]')).not.toBeNull();
    expect(cell!.querySelector('[data-sc-role="placement-missing"]')).toBeNull();

    // Routed into the real per-element widget renderer with a full-bleed box
    // sized to the placement's SCREEN rectangle (480×540 × scale 2).
    expect(renderWidgetElement).toHaveBeenCalledTimes(1);
    const obj = renderWidgetElement.mock.calls[0]![0];
    expect(obj.width).toBe(960);
    expect(obj.height).toBe(1080);
    expect(obj.data?.elementType).toBe(ElementType.WIDGET_QUEUE);
  });

  it('renders a "Widget unavailable" frame for an unknown widget kind', () => {
    const composition: ResolvedComposition = {
      id: 'cWbad',
      name: 'Bogus widget',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        widgetPlacement('bad', { x: 0, y: 0, w: 100, h: 100, zIndex: 0 }, 'not_a_widget'),
      ],
    };

    handle = renderCompositionToDOM(composition, mount, SCREEN, {});

    expect(renderWidgetElement).not.toHaveBeenCalled();
    const missing = mount.querySelector('[data-sc-role="placement-missing"]');
    expect(missing).not.toBeNull();
    expect(missing!.textContent).toBe('Widget unavailable');
  });

  it('disposes the standalone widget (stops its timers) on teardown', () => {
    const composition: ResolvedComposition = {
      id: 'cWdisp',
      name: 'Clock',
      canvasW: 1920,
      canvasH: 1080,
      backgroundColor: null,
      audioTrack: null,
      placements: [
        widgetPlacement('clk', { x: 0, y: 0, w: 200, h: 200, zIndex: 0 }, ElementType.WIDGET_CLOCK),
      ],
    };
    handle = renderCompositionToDOM(composition, mount, SCREEN, {});
    expect(renderWidgetElement).toHaveBeenCalledTimes(1);

    handle.dispose();
    handle = null;
    expect(disposeWidgetElement).toHaveBeenCalledTimes(1);
  });
});
