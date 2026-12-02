import type { FabricObject } from 'fabric';
import {
  ElementType,
  WIDGET_KINDS,
  type ElementConfig,
} from '@vewport/shared-types';

import { createImageElement } from './ImageElement';
import { createShapeElement } from './ShapeElement';
import { createTextElement } from './TextElement';
import { createVideoElement } from './VideoElement';
import { createWidgetElement, type WidgetElementType } from './WidgetElement';

export interface FactoryResult {
  object: FabricObject;
  id: string;
}

type FactoryFn = (config: ElementConfig) => FactoryResult;

const factories: Partial<Record<ElementType, FactoryFn>> = {
  [ElementType.TEXT]: (config) => {
    if (config.type !== ElementType.TEXT) {
      throw new Error('registry invariant: non-TEXT config routed to TEXT factory');
    }
    const { object, id } = createTextElement(config);
    return { object, id };
  },
  [ElementType.IMAGE]: (config) => {
    if (config.type !== ElementType.IMAGE) {
      throw new Error('registry invariant: non-IMAGE config routed to IMAGE factory');
    }
    const { object, id } = createImageElement(config);
    return { object, id };
  },
  [ElementType.SHAPE]: (config) => {
    if (config.type !== ElementType.SHAPE) {
      throw new Error('registry invariant: non-SHAPE config routed to SHAPE factory');
    }
    const { object, id } = createShapeElement(config);
    return { object, id };
  },
  [ElementType.VIDEO]: (config) => {
    if (config.type !== ElementType.VIDEO) {
      throw new Error('registry invariant: non-VIDEO config routed to VIDEO factory');
    }
    const { object, id } = createVideoElement(config);
    return { object, id };
  },
};

// Every widget kind shares one generic factory (`createWidgetElement`
// attaches the kind-specific preset config), so register them by iterating
// the canonical WIDGET_KINDS list — adding a widget needs no edit here.
for (const kind of WIDGET_KINDS) {
  factories[kind] = makeWidgetFactory(kind);
}

function makeWidgetFactory(widgetType: WidgetElementType): FactoryFn {
  return (config) => {
    if (config.type !== widgetType) {
      throw new Error(
        `registry invariant: ${config.type} config routed to ${widgetType} factory`,
      );
    }
    const { object, id } = createWidgetElement(widgetType, config);
    return { object, id };
  };
}

export function createElementFromConfig(config: ElementConfig): FactoryResult {
  const factory = factories[config.type];
  if (!factory) {
    throw new Error(
      `Element type "${config.type}" has no factory yet — widget and group factories land in Phase 4.`,
    );
  }
  return factory(config);
}

export function isElementTypeSupported(type: ElementType): boolean {
  return factories[type] !== undefined;
}
