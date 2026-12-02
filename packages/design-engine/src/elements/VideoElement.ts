import * as fabric from 'fabric';
import {
  ElementType,
  type VideoElementProperties,
} from '@vewport/shared-types';

import { attachElementData } from './BaseElement';

const DEFAULTS: VideoElementProperties = {
  name: 'Video',
  x: 80,
  y: 80,
  width: 480,
  height: 270,
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  src: '',
  autoplay: true,
  loop: true,
  muted: true,
};

/**
 * Videos are represented as a fabric.Rect proxy at authoring time so the
 * designer canvas has a real hit target, plus the full
 * VideoElementProperties snapshot stored in `data.videoConfig` for the
 * player renderer.  At render time the player swaps the rect for a
 * real `<video>` element bound to the rect's bounding box.
 */
export function createVideoElement(
  overrides: Partial<VideoElementProperties> & { id?: string } = {},
): { object: fabric.Rect; id: string; props: VideoElementProperties } {
  const props: VideoElementProperties = { ...DEFAULTS, ...overrides };

  const rect = new fabric.Rect({
    left: props.x,
    top: props.y,
    width: props.width,
    height: props.height,
    angle: props.rotation,
    opacity: props.opacity,
    fill: '#0f172a',
    stroke: '#334155',
    strokeWidth: 1,
  });

  const id = attachElementData(rect, {
    id: overrides.id,
    name: props.name,
    elementType: ElementType.VIDEO,
    visible: props.visible,
    locked: props.locked,
  });

  rect.set({
    data: {
      ...(rect.get('data') as Record<string, unknown>),
      videoConfig: {
        src: props.src,
        autoplay: props.autoplay,
        loop: props.loop,
        muted: props.muted,
        // External-embed routing (YouTube / Vimeo / webpage). Omitted on a
        // normal direct-video element so the serialised shape is unchanged
        // and the player renders a `<video>` exactly as before. When
        // `isEmbed` is true the player frames `embedUrl` in a sandboxed
        // iframe instead.
        ...(props.isEmbed ? { isEmbed: true, embedUrl: props.embedUrl ?? '' } : {}),
      },
    },
  });

  return { object: rect, id, props };
}
