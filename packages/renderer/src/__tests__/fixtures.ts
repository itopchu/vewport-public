import type { DesignData } from '@vewport/shared-types';
import type { FabricObject } from '../types';

/**
 * Builds a minimal `DesignData` wrapping a handful of fabric objects.
 * Tests stay isolated from the design-engine/fabric dependency by
 * constructing the JSON shape directly.
 */
export function makeDesign(
  width: number,
  height: number,
  objects: FabricObject[],
  backgroundColor = '#ffffff',
): DesignData {
  return {
    version: 1,
    width,
    height,
    backgroundColor,
    canvasJSON: {
      version: '6.0.0',
      objects,
      backgroundColor,
    } as unknown as DesignData['canvasJSON'],
    layerConfig: [],
    animationConfig: {},
    animations: null,
    metadata: { lastModified: new Date().toISOString(), engineVersion: 'test' },
  };
}

export function textbox(overrides: Partial<FabricObject> & { id: string; text: string }): FabricObject {
  return {
    type: 'Textbox',
    left: 0,
    top: 0,
    width: 200,
    height: 40,
    angle: 0,
    opacity: 1,
    fill: '#000',
    fontFamily: 'Inter',
    fontSize: 24,
    fontWeight: 400,
    fontStyle: 'normal',
    textAlign: 'left',
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function rect(overrides: Partial<FabricObject> & { id: string }): FabricObject {
  return {
    type: 'Rect',
    left: 10,
    top: 10,
    width: 100,
    height: 80,
    angle: 0,
    opacity: 1,
    fill: '#4f46e5',
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function ellipse(overrides: Partial<FabricObject> & { id: string }): FabricObject {
  return {
    type: 'Ellipse',
    left: 200,
    top: 20,
    width: 80,
    height: 80,
    angle: 0,
    opacity: 1,
    fill: '#10b981',
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function triangle(overrides: Partial<FabricObject> & { id: string }): FabricObject {
  return {
    type: 'Triangle',
    left: 300,
    top: 20,
    width: 80,
    height: 80,
    angle: 0,
    opacity: 1,
    fill: '#f59e0b',
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function line(overrides: Partial<FabricObject> & { id: string }): FabricObject {
  return {
    type: 'Line',
    left: 0,
    top: 0,
    width: 200,
    height: 0,
    x1: 0,
    y1: 0,
    x2: 200,
    y2: 0,
    stroke: '#000',
    strokeWidth: 2,
    opacity: 1,
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function image(overrides: Partial<FabricObject> & { id: string; src: string }): FabricObject {
  return {
    type: 'Image',
    left: 0,
    top: 0,
    width: 320,
    height: 180,
    angle: 0,
    opacity: 1,
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function video(
  overrides: Partial<FabricObject> & {
    id: string;
    src: string;
    autoplay?: boolean;
    muted?: boolean;
    loop?: boolean;
    volume?: number;
    posterUrl?: string;
  },
): FabricObject {
  return {
    type: 'Rect',
    left: 0,
    top: 0,
    width: 480,
    height: 270,
    angle: 0,
    opacity: 1,
    data: {
      id: overrides.id,
      elementType: 'video' as never,
      videoConfig: {
        src: overrides.src,
        autoplay: overrides.autoplay ?? true,
        loop: overrides.loop ?? true,
        muted: overrides.muted ?? true,
        volume: overrides.volume,
        posterUrl: overrides.posterUrl,
      },
    },
    ...overrides,
  } as FabricObject;
}

export function group(
  overrides: Partial<FabricObject> & { id: string; objects: FabricObject[] },
): FabricObject {
  return {
    type: 'Group',
    left: 0,
    top: 0,
    width: 300,
    height: 200,
    angle: 0,
    opacity: 1,
    data: { id: overrides.id },
    ...overrides,
  } as FabricObject;
}

export function widget(
  overrides: Partial<FabricObject> & {
    id: string;
    elementType:
      | 'widget_clock'
      | 'widget_weather'
      | 'widget_rss'
      | 'widget_qr'
      | 'widget_html'
      | 'widget_countdown'
      | 'widget_table'
      | 'widget_social'
      | 'widget_calendar';
    config: Record<string, unknown>;
  },
): FabricObject {
  return {
    type: 'Rect',
    left: 0,
    top: 0,
    width: 400,
    height: 200,
    angle: 0,
    opacity: 1,
    data: {
      id: overrides.id,
      elementType: overrides.elementType as never,
      config: overrides.config,
    },
    ...overrides,
  } as FabricObject;
}

export function mountContainer(width = 960, height = 540): HTMLDivElement {
  const host = document.createElement('div');
  // jsdom doesn't lay out, so pin client* directly via Object.defineProperty.
  Object.defineProperty(host, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(host, 'clientHeight', { value: height, configurable: true });
  document.body.appendChild(host);
  return host;
}
