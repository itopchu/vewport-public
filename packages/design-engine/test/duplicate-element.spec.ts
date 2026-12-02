import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AnimationCategory,
  ElementType,
  type PresetAnimationSpec,
} from '@vewport/shared-types';
import type { FabricObject } from 'fabric';

import { DesignEngine } from '../src/DesignEngine';
import { createCanvasElement } from './helpers/canvas';

interface Harness {
  engine: DesignEngine;
}

function setup(): Harness {
  const element = createCanvasElement(1920, 1080);
  const engine = new DesignEngine(element, {
    width: 1920,
    height: 1080,
    historyDebounceMs: 10,
  });
  return { engine };
}

/** Typed read of a fabric object's `data` blob for assertions. */
function readData(obj: FabricObject | null): Record<string, unknown> {
  if (!obj) throw new Error('readData: object is null');
  const data = (obj as FabricObject & { data?: Record<string, unknown> }).data;
  return data ?? {};
}

function entranceSpec(): PresetAnimationSpec {
  return {
    kind: 'preset',
    preset: 'fade-in',
    category: AnimationCategory.ENTRANCE,
    durationMs: 500,
    delayMs: 100,
    easing: 'ease-out',
  };
}

function emphasisSpec(): PresetAnimationSpec {
  return {
    kind: 'preset',
    preset: 'pulse',
    category: AnimationCategory.EMPHASIS,
    durationMs: 800,
    delayMs: 0,
    easing: 'ease-in-out',
  };
}

describe('DesignEngine — duplicateElement carries data', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('returns a new distinct id offset from the source', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' });
    const id2 = harness.engine.duplicateElement(id);
    expect(id2).not.toBe(id);
    const src = harness.engine.getElement(id);
    const clone = harness.engine.getElement(id2);
    expect(clone).toBeTruthy();
    expect(clone?.left).toBe((src?.left ?? 0) + 16);
    expect(clone?.top).toBe((src?.top ?? 0) + 16);
  });

  it('duplicates a TEXT element with its full styling', () => {
    const id = harness.engine.addElement(ElementType.TEXT, {
      text: 'Hello world',
      fontSize: 48,
      fontWeight: 700,
      fontStyle: 'italic',
      textAlign: 'center',
      color: '#ff0000',
      lineHeight: 1.5,
      letterSpacing: 40,
    });
    const id2 = harness.engine.duplicateElement(id);
    const clone = harness.engine.getElement(id2) as
      | (FabricObject & {
          text?: string;
          fontSize?: number;
          fontWeight?: number;
          fontStyle?: string;
          textAlign?: string;
          fill?: string;
          lineHeight?: number;
          charSpacing?: number;
        })
      | null;
    expect(clone).toBeTruthy();
    expect(clone?.text).toBe('Hello world');
    expect(clone?.fontSize).toBe(48);
    expect(clone?.fontWeight).toBe(700);
    expect(clone?.fontStyle).toBe('italic');
    expect(clone?.textAlign).toBe('center');
    expect(clone?.fill).toBe('#ff0000');
    expect(clone?.lineHeight).toBe(1.5);
    expect(clone?.charSpacing).toBe(40);
  });

  it('duplicates an IMAGE element carrying its data.src', () => {
    const id = harness.engine.addElement(ElementType.IMAGE, { src: '' });
    // The host mirrors the loaded URL onto data.src (setImageSrc does this
    // in the real flow; the factory leaves data.src unset until a load).
    const obj = harness.engine.getElement(id) as
      | (FabricObject & { data?: Record<string, unknown> })
      | null;
    obj?.set({
      data: { ...(obj.data ?? {}), src: 'https://cdn.example/pic.png' },
    });
    const id2 = harness.engine.duplicateElement(id);
    const data = readData(harness.engine.getElement(id2));
    expect(data.src).toBe('https://cdn.example/pic.png');
  });

  it('duplicates an IMAGE element and re-binds its mediaId onto the clone', () => {
    const id = harness.engine.addElement(ElementType.IMAGE, {
      src: 'https://cdn.example/asset.png',
    });
    // Mirror a library-picked binding the way setImageSrcFromMedia would.
    const obj = harness.engine.getElement(id) as
      | (FabricObject & { data?: Record<string, unknown> })
      | null;
    obj?.set({
      data: {
        ...(obj.data ?? {}),
        src: 'https://cdn.example/asset.png',
        mediaId: 'media-123',
      },
    });
    const id2 = harness.engine.duplicateElement(id);
    const data = readData(harness.engine.getElement(id2));
    expect(data.mediaId).toBe('media-123');
    expect(data.src).toBe('https://cdn.example/asset.png');
  });

  it('duplicates a VIDEO element carrying the full videoConfig', () => {
    const id = harness.engine.addElement(ElementType.VIDEO, {
      src: 'https://cdn.example/clip.mp4',
      autoplay: false,
      loop: false,
      muted: false,
    });
    // Enrich the source videoConfig with the fields the factory does not
    // write (volume / posterUrl / mediaId) the way the host would.
    const obj = harness.engine.getElement(id) as
      | (FabricObject & { data?: Record<string, unknown> })
      | null;
    const prev = (obj?.data?.videoConfig as Record<string, unknown>) ?? {};
    obj?.set({
      data: {
        ...(obj.data ?? {}),
        mediaId: 'vid-77',
        posterUrl: 'https://cdn.example/poster.jpg',
        videoConfig: {
          ...prev,
          src: 'https://cdn.example/clip.mp4',
          autoplay: false,
          loop: false,
          muted: false,
          volume: 0.3,
          posterUrl: 'https://cdn.example/poster.jpg',
        },
      },
    });
    const id2 = harness.engine.duplicateElement(id);
    const data = readData(harness.engine.getElement(id2));
    const vc = data.videoConfig as Record<string, unknown>;
    expect(vc).toBeTruthy();
    expect(vc.src).toBe('https://cdn.example/clip.mp4');
    expect(vc.autoplay).toBe(false);
    expect(vc.loop).toBe(false);
    expect(vc.muted).toBe(false);
    expect(vc.volume).toBe(0.3);
    expect(vc.posterUrl).toBe('https://cdn.example/poster.jpg');
    expect(data.mediaId).toBe('vid-77');
    expect(data.posterUrl).toBe('https://cdn.example/poster.jpg');
  });

  it('duplicates an external-embed VIDEO element preserving the embed routing', () => {
    const id = harness.engine.addElement(ElementType.VIDEO, { src: '' });
    harness.engine.markElementAsEmbed(
      id,
      'https://youtube.com/embed/abc',
      'embed-9',
    );
    const id2 = harness.engine.duplicateElement(id);
    const data = readData(harness.engine.getElement(id2));
    const vc = data.videoConfig as Record<string, unknown>;
    expect(data.isEmbed).toBe(true);
    expect(data.embedUrl).toBe('https://youtube.com/embed/abc');
    expect(vc.isEmbed).toBe(true);
    expect(vc.embedUrl).toBe('https://youtube.com/embed/abc');
    expect(data.mediaId).toBe('embed-9');
  });

  it('duplicates a SHAPE element preserving kind + styling', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, {
      shape: 'ellipse',
      fill: '#00ff00',
      stroke: '#0000ff',
      strokeWidth: 4,
    });
    const id2 = harness.engine.duplicateElement(id);
    const clone = harness.engine.getElement(id2) as
      | (FabricObject & { fill?: unknown; stroke?: unknown; strokeWidth?: number })
      | null;
    expect(clone?.fill).toBe('#00ff00');
    expect(clone?.stroke).toBe('#0000ff');
    expect(clone?.strokeWidth).toBe(4);
    // Ellipse-ness is observable via the serialized fabric type
    // (fabric v6.9 emits the PascalCase class name).
    expect(String(clone?.toObject().type).toLowerCase()).toBe('ellipse');
  });

  it('duplicates a WIDGET element carrying its config', () => {
    const id = harness.engine.addElement(ElementType.WIDGET_CLOCK, {
      config: { timezone: 'Europe/Amsterdam', format24h: true },
    });
    const id2 = harness.engine.duplicateElement(id);
    const data = readData(harness.engine.getElement(id2));
    const cfg = data.config as Record<string, unknown>;
    expect(cfg.timezone).toBe('Europe/Amsterdam');
    expect(cfg.format24h).toBe(true);
  });

  it('copies entrance / emphasis animation specs onto the clone id', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' });
    harness.engine.setElementAnimation(
      id,
      AnimationCategory.ENTRANCE,
      entranceSpec(),
    );
    harness.engine.setElementEmphasis(id, [emphasisSpec()]);

    const id2 = harness.engine.duplicateElement(id);
    const cloneAnims = harness.engine.getElementAnimations(id2);
    expect(cloneAnims.entrance?.kind).toBe('preset');
    expect((cloneAnims.entrance as PresetAnimationSpec | null)?.preset).toBe('fade-in');
    expect(cloneAnims.entrance?.durationMs).toBe(500);
    expect(cloneAnims.emphasis).toHaveLength(1);
    expect((cloneAnims.emphasis?.[0] as PresetAnimationSpec).preset).toBe('pulse');
  });

  it('copied animation specs are independent of the source (deep clone)', () => {
    const id = harness.engine.addElement(ElementType.SHAPE, { shape: 'rectangle' });
    harness.engine.setElementAnimation(
      id,
      AnimationCategory.ENTRANCE,
      entranceSpec(),
    );
    const id2 = harness.engine.duplicateElement(id);

    // Mutate the source spec; the clone must not change.
    harness.engine.setElementAnimation(id, AnimationCategory.ENTRANCE, {
      ...entranceSpec(),
      durationMs: 9999,
    });
    const cloneAnims = harness.engine.getElementAnimations(id2);
    expect(cloneAnims.entrance?.durationMs).toBe(500);
  });
});
