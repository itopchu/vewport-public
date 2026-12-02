import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignData, ScreenContentPayload } from '@vewport/shared-types';

/**
 * P2 — Emergency Alert renderer parity.
 *
 * An org-level alert resolves (server-side) to the SAME ScreenContentPayload
 * kinds the player already renders: a `design` payload (a chosen EMERGENCY
 * template's canvas, or a full-bleed layout synthesized from a raw message) or
 * a `livestream` payload (a takeover URL). These tests prove the player routes
 * both through the shared `@vewport/renderer` exactly as it does for any other
 * content — so a designer↔player divergence is impossible: a template alert
 * renders via `renderDesignToDOM`, a URL alert via `renderLivestreamToDOM`.
 */

const { renderDesignToDOM, renderLivestreamToDOM, livestreamDispose } =
  vi.hoisted(() => {
    const livestreamDispose = vi.fn();
    // The params are declared (even though unused) so `mock.calls[0][0]` is
    // typed as the baked DesignData rather than an empty tuple (TS2493).
    const renderDesignToDOM = vi.fn((_design?: unknown, _mount?: HTMLElement) => ({
      stage: document.createElement('div'),
      dispose: vi.fn(),
      update: vi.fn(),
      getElementById: vi.fn(() => null),
    }));
    const renderLivestreamToDOM = vi.fn((_url: string, mount: HTMLElement) => {
      const el = document.createElement('div');
      el.dataset['scRole'] = 'livestream';
      mount.appendChild(el);
      return { el, dispose: livestreamDispose };
    });
    return { renderDesignToDOM, renderLivestreamToDOM, livestreamDispose };
  });

vi.mock('@vewport/renderer', () => ({
  renderCompositionToDOM: vi.fn((_composition, mount) => {
    const root = document.createElement('div');
    root.dataset['scRole'] = 'composition-root';
    mount.appendChild(root);
    return {
      apply: vi.fn(),
      replayMedia: vi.fn(),
      getPlacementCount: vi.fn(() => 0),
      dispose: vi.fn(() => {
        if (root.parentNode) root.parentNode.removeChild(root);
      }),
    };
  }),
  ensureFontsReady: vi.fn(() => Promise.resolve()),
  renderDesignToDOM,
  runTransition: vi.fn(() => Promise.resolve()),
  renderLivestreamToDOM,
}));

vi.mock('@vewport/animation-engine', () => ({
  AnimationCategory: {},
  playAnimation: vi.fn(),
  playDesignAnimations: vi.fn(),
  playEmphasisLoop: vi.fn(() => ({ kill: vi.fn() })),
}));

import { ContentRenderer } from '../ContentRenderer';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

/** An alert-shaped DesignData (full-bleed background + a couple of text rows). */
function alertDesignData(): DesignData {
  return {
    version: 1,
    width: 1920,
    height: 1080,
    backgroundColor: '#7F1D1D',
    canvasJSON: {
      version: '6.0.0',
      background: '#7F1D1D',
      backgroundColor: '#7F1D1D',
      objects: [
        { type: 'textbox', text: 'EMERGENCY ALERT', data: { id: 'eyebrow' } },
        { type: 'textbox', text: 'Evacuate now', data: { id: 'title' } },
      ],
    },
    layerConfig: [],
    animationConfig: {},
    metadata: { lastModified: '2026-06-10T00:00:00.000Z', engineVersion: '0.1.0' },
  };
}

function alertDesignPayload(): ScreenContentPayload {
  return {
    kind: 'design',
    design: alertDesignData(),
    designId: 'alert-1',
    designName: 'Custom message',
    assignedAt: '2026-06-10T00:00:00.000Z',
    reason: 'assigned',
  };
}

function alertUrlPayload(url: string): ScreenContentPayload {
  return {
    kind: 'livestream',
    url,
    assignedAt: '2026-06-10T00:00:00.000Z',
    reason: 'assigned',
  };
}

function playlistPayload(): ScreenContentPayload {
  return {
    kind: 'playlist',
    playlist: { id: 'p1', name: 'Loop', items: [] } as never,
    playlistId: 'p1',
    playlistName: 'Loop',
    assignedAt: '2026-06-10T00:00:00.000Z',
    reason: 'assigned',
  };
}

describe('ContentRenderer — Emergency Alert parity (P2)', () => {
  let mount: HTMLElement;

  beforeEach(() => {
    renderDesignToDOM.mockClear();
    renderLivestreamToDOM.mockClear();
    livestreamDispose.mockClear();
    mount = document.createElement('div');
    document.body.appendChild(mount);
  });

  afterEach(() => {
    mount.remove();
  });

  it('renders a DESIGN alert through the shared renderer (renderDesignToDOM)', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(alertDesignPayload());
    await flush();

    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);
    // The exact baked DesignData is what the shared renderer draws — identical
    // to how the designer renders it (parity).
    expect(renderDesignToDOM.mock.calls[0]?.[0]).toMatchObject({
      backgroundColor: '#7F1D1D',
    });
    expect(cr.getLastContent()?.kind).toBe('design');
  });

  it('renders a URL alert through the shared livestream path (renderLivestreamToDOM)', () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(alertUrlPayload('https://alerts.example.com/evac'));

    expect(renderLivestreamToDOM).toHaveBeenCalledTimes(1);
    expect(renderLivestreamToDOM.mock.calls[0]?.[0]).toBe(
      'https://alerts.example.com/evac',
    );
    expect(cr.getLastContent()?.kind).toBe('livestream');
  });

  it('restores normal content when the alert clears (design alert → playlist)', async () => {
    const cr = new ContentRenderer({ mount, screenId: 's1' });
    cr.setContent(alertDesignPayload());
    await flush();
    expect(renderDesignToDOM).toHaveBeenCalledTimes(1);

    // Auto-restore / clear re-resolves to the underlying playlist.
    cr.setContent(playlistPayload());
    await flush();
    expect(cr.getLastContent()?.kind).toBe('playlist');
  });
});
