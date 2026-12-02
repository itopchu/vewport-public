'use client';

import { ElementType, isWidgetKind } from '@vewport/shared-types';
import { WIDGET_CATALOG, type WidgetPropertiesProps } from './widget-catalog';

interface WidgetPropertiesSectionProps extends WidgetPropertiesProps {
  elementType: ElementType;
}

/**
 * Renders the property editor for a widget element by looking it up in the
 * single {@link WIDGET_CATALOG}. The previous hand-maintained 12-case switch
 * (and its parallel 12-import list) is gone: the catalog is
 * `Record<WidgetKind, …>`, so a new widget that forgets its editor fails the
 * build instead of silently showing nothing.
 */
export function WidgetPropertiesSection({
  engine,
  id,
  fabricObject,
  elementType,
}: WidgetPropertiesSectionProps): JSX.Element | null {
  if (!isWidgetKind(elementType)) return null;
  const { PropertiesSection } = WIDGET_CATALOG[elementType];
  return <PropertiesSection engine={engine} id={id} fabricObject={fabricObject} />;
}

export function isWidgetElementType(type: ElementType | undefined): boolean {
  return isWidgetKind(type);
}
