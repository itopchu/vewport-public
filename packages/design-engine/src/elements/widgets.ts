/**
 * Kind-specific widget factory helpers. These are thin wrappers around
 * `createWidgetElement(widgetType, overrides)` that exist so callers can
 * import `createSocialWidgetElement({...})` / `createCalendarWidgetElement({...})`
 * without threading the `ElementType` enum themselves. The shared
 * factory in `WidgetElement.ts` already owns defaults, data-attachment,
 * and sizing — these wrappers do NOT duplicate that logic.
 *
 * Added during Session 6.1 Track A (social + calendar). Track B appends
 * `createTableWidgetElement` below — edits to this file are append-only.
 */
import type * as fabric from 'fabric';
import {
  ElementType,
  type CalendarWidgetConfig,
  type ChartWidgetConfig,
  type SocialWidgetConfig,
  type TableWidgetConfig,
  type WidgetElementProperties,
} from '@vewport/shared-types';

import { createWidgetElement } from './WidgetElement';

export interface WidgetFactoryResult {
  object: fabric.Rect;
  id: string;
  props: WidgetElementProperties;
}

interface SocialFactoryOptions
  extends Partial<Omit<WidgetElementProperties, 'config'>> {
  id?: string;
  config?: Partial<SocialWidgetConfig>;
}

interface CalendarFactoryOptions
  extends Partial<Omit<WidgetElementProperties, 'config'>> {
  id?: string;
  config?: Partial<CalendarWidgetConfig>;
}

export function createSocialWidgetElement(
  options: SocialFactoryOptions = {},
): WidgetFactoryResult {
  return createWidgetElement(ElementType.WIDGET_SOCIAL, {
    ...options,
    config: options.config as WidgetElementProperties['config'] | undefined,
  });
}

export function createCalendarWidgetElement(
  options: CalendarFactoryOptions = {},
): WidgetFactoryResult {
  return createWidgetElement(ElementType.WIDGET_CALENDAR, {
    ...options,
    config: options.config as WidgetElementProperties['config'] | undefined,
  });
}

interface TableFactoryOptions
  extends Partial<Omit<WidgetElementProperties, 'config'>> {
  id?: string;
  config?: Partial<TableWidgetConfig>;
}

/**
 * Track B (Session 6.1) — table widget factory. Returns a widget rect
 * pre-populated with `TABLE_DEFAULT_CONFIG`, allowing per-call overrides
 * of the CSV string, header flag, alt-row flag, and colours.
 */
export function createTableWidgetElement(
  options: TableFactoryOptions = {},
): WidgetFactoryResult {
  return createWidgetElement(ElementType.WIDGET_TABLE, {
    ...options,
    config: options.config as WidgetElementProperties['config'] | undefined,
  });
}

interface ChartFactoryOptions
  extends Partial<Omit<WidgetElementProperties, 'config'>> {
  id?: string;
  config?: Partial<ChartWidgetConfig>;
}

/**
 * P1c — chart widget factory. Returns a widget rect pre-populated with
 * `CHART_DEFAULT_CONFIG`, allowing per-call overrides of the chart type,
 * data source, label/value columns, title, and colour.
 */
export function createChartWidgetElement(
  options: ChartFactoryOptions = {},
): WidgetFactoryResult {
  return createWidgetElement(ElementType.WIDGET_CHART, {
    ...options,
    config: options.config as WidgetElementProperties['config'] | undefined,
  });
}
