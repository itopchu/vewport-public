import * as fabric from 'fabric';
import {
  ElementType,
  isPolygonShape,
  shapePolygonPoints,
  type ShapeElementProperties,
  type ShapeKind,
} from '@vewport/shared-types';

import { attachElementData } from './BaseElement';

const DEFAULTS: ShapeElementProperties = {
  name: 'Shape',
  x: 100,
  y: 100,
  width: 200,
  height: 120,
  rotation: 0,
  opacity: 1,
  visible: true,
  locked: false,
  shape: 'rectangle',
  fill: '#6366f1',
  stroke: 'transparent',
  strokeWidth: 0,
  borderRadius: 0,
};

/**
 * Replace fabric.Line's default scale-corner controls with two
 * endpoint-drag controls so the user can grab either end of the line
 * and reposition that point freely (instead of scaling the whole line
 * proportionally). This matches how Figma / Sketch / Illustrator handle
 * line + arrow endpoints.
 *
 * IMPORTANT — fabric.Line is a "centre origin" object. The user gives
 * it x1/y1/x2/y2 in scene coords; fabric immediately computes the
 * centroid, sets left/top so the centre aligns with the centroid, and
 * stores the original x1..y2 verbatim. The handles therefore must be
 * placed using fabric's standard normalised x/y in [-0.5, 0.5] (the
 * default positionHandler then composes the line's own translate +
 * rotate + scale + viewport matrices to draw the handle at the right
 * pixel). The previous implementation tried to bypass that math and
 * paid for it with broken hit boxes.
 */
function attachLineEndpointControls(line: fabric.Line): void {
  // Endpoint 1 (x1, y1) lives at local-x `(xMult * width)/2` where
  // `xMult = x1 <= x2 ? -1 : 1` (see fabric Line.calcLinePoints). The
  // normalised position is therefore `xMult / 2`. Endpoint 2 is the
  // mirror. Recomputed on every render in case the user just dragged
  // a handle past the centroid (which flips xMult / yMult).
  const endpointNormalised = (
    isStart: boolean,
  ): { x: number; y: number } => {
    const xMult = line.x1 <= line.x2 ? -1 : 1;
    const yMult = line.y1 <= line.y2 ? -1 : 1;
    return isStart
      ? { x: xMult / 2, y: yMult / 2 }
      : { x: -xMult / 2, y: -yMult / 2 };
  };

  // Custom positionHandler. We override fabric's default formula
  // because the control's `x/y` are static — for a line they need to
  // re-evaluate every frame against the live line coords.
  const endpointPositionHandler = (
    isStart: boolean,
  ): NonNullable<fabric.Control['positionHandler']> =>
    function handler(dim, finalMatrix): fabric.Point {
      const n = endpointNormalised(isStart);
      // `finalMatrix` already encodes translate(center)+rotate(angle)
      // and the viewport transform (minus its own scale, which is then
      // re-applied via `dim`). Multiplying our normalised local point
      // through it yields screen-pixel coords for the handle.
      return new fabric.Point(n.x * dim.x, n.y * dim.y).transform(finalMatrix);
    };

  // actionHandler — pointer is mid-drag. `(x, y)` are scene-space
  // canvas coords. We write the new endpoint into x1/y1 or x2/y2 in
  // that same space and let fabric's `_setWidthHeight` recompute
  // width/height + recentre the object (it does this automatically
  // inside Line._set whenever x1..y2 change).
  const endpointActionHandler = (
    isStart: boolean,
  ): NonNullable<fabric.Control['actionHandler']> =>
    function handler(_eventData, transform, x, y): boolean {
      const l = transform.target as fabric.Line;
      // Read the OTHER endpoint's scene coords up front so we keep it
      // pinned while only the dragged end moves.
      const otherX = isStart ? l.x2 : l.x1;
      const otherY = isStart ? l.y2 : l.y1;
      // Setting one coord at a time would trigger two _setWidthHeight
      // re-centerings; group both into a single `set` call so fabric
      // recomputes once with consistent state.
      if (isStart) {
        l.set({ x1: x, y1: y, x2: otherX, y2: otherY });
      } else {
        l.set({ x1: otherX, y1: otherY, x2: x, y2: y });
      }
      l.setCoords();
      return true;
    };

  line.controls = {
    p1: new fabric.Control({
      x: 0,
      y: 0,
      positionHandler: endpointPositionHandler(true),
      actionHandler: endpointActionHandler(true),
      cursorStyle: 'crosshair',
      actionName: 'modifyEndpoint',
      render: fabric.controlsUtils.renderCircleControl,
    }),
    p2: new fabric.Control({
      x: 0,
      y: 0,
      positionHandler: endpointPositionHandler(false),
      actionHandler: endpointActionHandler(false),
      cursorStyle: 'crosshair',
      actionName: 'modifyEndpoint',
      render: fabric.controlsUtils.renderCircleControl,
    }),
  };
  // Disable scaling, skewing, and the rotation handle on lines —
  // they don't make sense once we're editing endpoints directly. The
  // "rotate the line" interaction comes for free: dragging an endpoint
  // around the other one rotates the line in place.
  line.lockScalingX = true;
  line.lockScalingY = true;
  line.lockSkewingX = true;
  line.lockSkewingY = true;
  line.hasBorders = true;
  line.padding = 4;
}

function buildShape(
  kind: ShapeKind,
  props: ShapeElementProperties,
): fabric.FabricObject {
  const base = {
    left: props.x,
    top: props.y,
    width: props.width,
    height: props.height,
    angle: props.rotation,
    opacity: props.opacity,
    fill: props.fill,
    stroke: props.stroke,
    strokeWidth: props.strokeWidth,
  };

  switch (kind) {
    case 'rectangle':
      return new fabric.Rect({ ...base, rx: props.borderRadius, ry: props.borderRadius });
    case 'ellipse':
      return new fabric.Ellipse({ ...base, rx: props.width / 2, ry: props.height / 2 });
    case 'triangle':
      return new fabric.Triangle(base);
    case 'line': {
      // fabric.Line is a 2-point primitive. Forward the full transform
      // and style set so a line carries angle/opacity/fill, then
      // override its corner controls with endpoint-drag handles so the
      // operator can grab either end and move it freely.
      const stroke =
        props.stroke && props.stroke !== 'transparent' ? props.stroke : props.fill;
      const sw = props.strokeWidth > 0 ? props.strokeWidth : 2;
      const line = new fabric.Line(
        [props.x, props.y, props.x + props.width, props.y + props.height],
        {
          stroke,
          strokeWidth: Math.max(1, sw),
          opacity: props.opacity,
          angle: props.rotation,
          strokeUniform: true,
          fill: 'transparent',
        },
      );
      attachLineEndpointControls(line);
      return line;
    }
    case 'arrow':
    case 'star': {
      // Polygon shapes are built from the SHARED geometry formula so the
      // editor's fabric.Polygon and the player's SVG <polygon> are identical.
      // Points span [0,width]×[0,height]; with origin top-left the bounding
      // box lands at (x, y) like the box primitives. Resize is NOT baked
      // (see bakeScale) — the renderer recomputes the outline from the scaled
      // box via the same linear formula.
      const pts = shapePolygonPoints(kind, props.width, props.height) ?? [];
      return new fabric.Polygon(pts, {
        left: props.x,
        top: props.y,
        angle: props.rotation,
        opacity: props.opacity,
        fill: props.fill,
        stroke: props.stroke,
        strokeWidth: props.strokeWidth,
        originX: 'left',
        originY: 'top',
        objectCaching: false,
      });
    }
    default: {
      const _exhaustive: never = kind;
      throw new Error(`Unsupported shape kind: ${String(_exhaustive)}`);
    }
  }
}

/**
 * Fabric's default behaviour on corner-resize is to multiply
 * `scaleX/scaleY` rather than update the shape's intrinsic dimensions.
 * For Ellipse this means `rx`/`ry` are unchanged and the rendered shape
 * is correct ONLY because the renderer applies scale on top — but
 * serialization, hit-testing, and rotated-resize all get confused.
 *
 * `bakeScale` writes the post-resize size back into the source-of-truth
 * properties (width/height/rx/ry) and resets scale to 1, so every
 * shape behaves the same way as a freshly-created one.
 */
function bakeScale(object: fabric.FabricObject): void {
  const sx = object.scaleX ?? 1;
  const sy = object.scaleY ?? 1;
  if (sx === 1 && sy === 1) return;
  if (object instanceof fabric.Ellipse) {
    object.set({
      rx: (object.rx ?? 0) * sx,
      ry: (object.ry ?? 0) * sy,
      width: (object.width ?? 0) * sx,
      height: (object.height ?? 0) * sy,
      scaleX: 1,
      scaleY: 1,
    });
  } else if (object instanceof fabric.Line) {
    // Lines are point-based; their bounding box is derived. Skip baking
    // (strokeUniform handles the visual thickness; coords already track
    // the new endpoints).
    return;
  } else if (object instanceof fabric.Polygon) {
    // Arrow / star are box-driven via a LINEAR point formula that the renderer
    // recomputes from the (scaled) bounding box, so leaving scaleX/scaleY
    // unbaked renders identically. Baking width/height WITHOUT recomputing the
    // points would desync the outline from the box — so skip, like lines.
    return;
  } else {
    object.set({
      width: (object.width ?? 0) * sx,
      height: (object.height ?? 0) * sy,
      scaleX: 1,
      scaleY: 1,
    });
  }
  object.setCoords();
}

export function createShapeElement(
  overrides: Partial<ShapeElementProperties> & { id?: string } = {},
): { object: fabric.FabricObject; id: string; props: ShapeElementProperties } {
  const props: ShapeElementProperties = { ...DEFAULTS, ...overrides };
  const object = buildShape(props.shape, props);

  // Bake the resize into the shape's intrinsic dimensions so its data
  // round-trips through serialization without depending on scaleX/scaleY.
  object.on('modified', () => {
    bakeScale(object);
    object.canvas?.requestRenderAll();
  });

  const id = attachElementData(object, {
    id: overrides.id,
    name: props.name,
    elementType: ElementType.SHAPE,
    visible: props.visible,
    locked: props.locked,
  });

  // Polygon shapes (arrow/star) all serialise as fabric `polygon`, so the
  // renderer can't tell them apart by type — stamp the kind onto `data` so it
  // can recompute the right outline from the shared geometry.
  if (isPolygonShape(props.shape)) {
    const current =
      (object as fabric.FabricObject & { data?: Record<string, unknown> })
        .data ?? {};
    object.set({ data: { ...current, shapeKind: props.shape } });
  }

  return { object, id, props };
}
