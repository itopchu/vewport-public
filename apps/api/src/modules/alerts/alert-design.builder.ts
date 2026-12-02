import {
  AlertSeverity,
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  ElementType,
} from '@vewport/shared-types';
import type { DesignData } from '@vewport/shared-types';

/**
 * P2 — synthesize a full-bleed alert `DesignData` from a raw operator message.
 *
 * The output is an ordinary `DesignData` (the same Fabric-JSON shape the seeded
 * alert templates and SeedSystemTemplates produce), so the shared renderer
 * draws a message alert byte-for-byte the way it draws any design — the
 * designer↔player parity invariant holds with no special-case render path. The
 * baked result is stored on `alert_broadcasts.content_design` and resolved into
 * a `design` ScreenContentPayload by `ScreensService.resolveActiveContentForScreen`.
 *
 * Colours here are CONTENT data (canvas element fills), exactly like the seed
 * templates — they are not component theming, so the `no-raw-hex` token gate
 * does not apply (this file lives in `apps/api`, and the values are persisted
 * design content, the allow-listed "designer element colors" case).
 */

const CANVAS_W = 1920;
const CANVAS_H = 1080;

interface FabricObjectData {
  id: string;
  layerName: string;
  elementType: 'rect' | 'text';
  layerVisible: boolean;
  layerLocked: boolean;
}

interface FabricObject {
  type: 'rect' | 'textbox';
  left: number;
  top: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  angle: number;
  fill: string;
  opacity: number;
  originX: 'left';
  originY: 'top';
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string;
  textAlign?: string;
  lineHeight?: number;
  data: FabricObjectData;
}

interface SeverityStyle {
  bg: string;
  band: string;
  eyebrow: string;
  eyebrowFill: string;
  defaultTitle: string;
}

const SEVERITY_STYLES: Record<AlertSeverity, SeverityStyle> = {
  [AlertSeverity.INFO]: {
    bg: '#064E3B',
    band: '#10B981',
    eyebrow: 'NOTICE',
    eyebrowFill: '#052E2B',
    defaultTitle: 'Notice',
  },
  [AlertSeverity.WARNING]: {
    bg: '#78350F',
    band: '#F59E0B',
    eyebrow: 'IMPORTANT',
    eyebrowFill: '#111827',
    defaultTitle: 'Important update',
  },
  [AlertSeverity.CRITICAL]: {
    bg: '#7F1D1D',
    band: '#FECACA',
    eyebrow: 'EMERGENCY ALERT',
    eyebrowFill: '#7F1D1D',
    defaultTitle: 'Emergency alert',
  },
};

function rect(
  id: string,
  name: string,
  left: number,
  top: number,
  width: number,
  height: number,
  fill: string,
): FabricObject {
  return {
    type: 'rect',
    left,
    top,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    data: {
      id,
      layerName: name,
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

function text(
  id: string,
  name: string,
  left: number,
  top: number,
  width: number,
  height: number,
  value: string,
  fontSize: number,
  fontWeight: string,
  fill: string,
): FabricObject {
  return {
    type: 'textbox',
    left,
    top,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text: value,
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize,
    fontWeight,
    textAlign: 'center',
    lineHeight: 1.2,
    data: {
      id,
      layerName: name,
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  };
}

export interface AlertMessageInput {
  message: string;
  /** Optional headline; a severity-appropriate default is used when omitted. */
  title?: string;
  severity: AlertSeverity;
}

/**
 * Build a full-bleed `DesignData` for a raw-message emergency alert. Deterministic
 * (same inputs ⇒ same canvas), so every targeted screen renders an identical
 * takeover.
 */
export function buildAlertMessageDesign(input: AlertMessageInput): DesignData {
  const style = SEVERITY_STYLES[input.severity];
  const heading = (input.title ?? style.defaultTitle).slice(0, 200);
  const body = input.message.slice(0, 600);

  const objects: FabricObject[] = [
    rect('alert-msg-band', 'Alert band', 0, 0, CANVAS_W, 200, style.band),
    text(
      'alert-msg-eyebrow',
      'Eyebrow',
      0,
      56,
      CANVAS_W,
      100,
      style.eyebrow,
      84,
      '900',
      style.eyebrowFill,
    ),
    text(
      'alert-msg-title',
      'Title',
      120,
      340,
      1680,
      220,
      heading,
      96,
      '800',
      '#FFFFFF',
    ),
    text(
      'alert-msg-body',
      'Body',
      200,
      660,
      1520,
      300,
      body,
      52,
      '500',
      '#F8FAFC',
    ),
  ];

  return {
    version: DESIGN_DATA_VERSION,
    width: CANVAS_W,
    height: CANVAS_H,
    backgroundColor: style.bg,
    canvasJSON: {
      version: '6.0.0',
      background: style.bg,
      backgroundColor: style.bg,
      objects,
    },
    layerConfig: objects.map((o) => ({
      id: o.data.id,
      name: o.data.layerName,
      type: o.type === 'textbox' ? ElementType.TEXT : ElementType.SHAPE,
      visible: true,
      locked: false,
    })),
    animationConfig: {},
    metadata: {
      lastModified: new Date().toISOString(),
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}
