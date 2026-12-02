import {
  ElementType,
  isWidgetKind,
  type BellCountdownWidgetConfig,
  type CalendarWidgetConfig,
  type ChartWidgetConfig,
  type ClockWidgetConfig,
  type CountdownWidgetConfig,
  type FxWidgetConfig,
  type HtmlWidgetConfig,
  type MenuBoardWidgetConfig,
  type QrWidgetConfig,
  type QueueWidgetConfig,
  type RoomStatusWidgetConfig,
  type RssWidgetConfig,
  type SocialWidgetConfig,
  type TableWidgetConfig,
  type WeatherWidgetConfig,
  type WidgetKind,
} from '@vewport/shared-types';
import { applyBox, resolveBox } from '../box';
import type { FabricObjectBase, RenderOptions } from '../types';
import { applyBellWidget } from './widgets/bell';
import { applyCalendarWidget } from './widgets/calendar';
import { applyChartWidget } from './widgets/chart';
import { applyClockWidget } from './widgets/clock';
import { runCleanup, type WidgetCleanup } from './widgets/common';
import { applyCountdownWidget } from './widgets/countdown';
import { applyFxWidget } from './widgets/fx';
import { applyHtmlWidget } from './widgets/html';
import { applyQrWidget } from './widgets/qr';
import { applyRssWidget } from './widgets/rss';
import { applySocialWidget } from './widgets/social';
import { renderMenuWidget } from './widgets/menu';
import { renderQueueWidget } from './widgets/queue';
import { renderRoomWidget } from './widgets/room';
import { renderTableWidget } from './widgets/table';
import { applyWeatherWidget } from './widgets/weather';

const cleanups = new WeakMap<HTMLElement, WidgetCleanup>();

/**
 * Uniform render signature every widget is adapted to. The per-widget apply
 * functions take different argument subsets (some need `opts`, some manage
 * their own polling via `cleanups`, some are pure); each entry below adapts
 * its function to this shape. `config` is `unknown` here and narrowed by the
 * cast inside each adapter — exactly what the old `switch` did, but keyed by
 * an EXHAUSTIVE `Record<WidgetKind, …>` so a new widget that forgets a
 * renderer entry fails `tsc` instead of silently rendering "Unsupported".
 */
type WidgetRenderer = (
  el: HTMLElement,
  config: unknown,
  opts: RenderOptions,
  cleanups: WeakMap<HTMLElement, WidgetCleanup>,
) => void;

const WIDGET_RENDERERS: Record<WidgetKind, WidgetRenderer> = {
  [ElementType.WIDGET_CLOCK]: (el, config, _opts, cl) =>
    applyClockWidget(el, config as ClockWidgetConfig, cl),
  [ElementType.WIDGET_WEATHER]: (el, config, opts, cl) =>
    applyWeatherWidget(el, config as WeatherWidgetConfig, opts, cl),
  [ElementType.WIDGET_RSS]: (el, config, opts, cl) =>
    applyRssWidget(el, config as RssWidgetConfig, opts, cl),
  [ElementType.WIDGET_QR]: (el, config) =>
    applyQrWidget(el, config as QrWidgetConfig),
  [ElementType.WIDGET_HTML]: (el, config) =>
    applyHtmlWidget(el, config as HtmlWidgetConfig),
  [ElementType.WIDGET_COUNTDOWN]: (el, config, _opts, cl) =>
    applyCountdownWidget(el, config as CountdownWidgetConfig, cl),
  [ElementType.WIDGET_SOCIAL]: (el, config, opts, cl) =>
    applySocialWidget(el, config as SocialWidgetConfig, opts, cl),
  [ElementType.WIDGET_CALENDAR]: (el, config, opts, cl) =>
    applyCalendarWidget(el, config as CalendarWidgetConfig, opts, cl),
  [ElementType.WIDGET_TABLE]: (el, config, opts, cl) =>
    renderTableWidget(el, config as TableWidgetConfig, opts, cl),
  [ElementType.WIDGET_FX]: (el, config, opts, cl) =>
    applyFxWidget(el, config as FxWidgetConfig, opts, cl),
  [ElementType.WIDGET_CHART]: (el, config, opts, cl) =>
    applyChartWidget(el, config as ChartWidgetConfig, opts, cl),
  [ElementType.WIDGET_QUEUE]: (el, config, opts, cl) =>
    renderQueueWidget(el, config as QueueWidgetConfig, opts, cl),
  [ElementType.WIDGET_MENU]: (el, config, opts, cl) =>
    renderMenuWidget(el, config as MenuBoardWidgetConfig, opts, cl),
  [ElementType.WIDGET_ROOM]: (el, config, opts, cl) =>
    renderRoomWidget(el, config as RoomStatusWidgetConfig, opts, cl),
  [ElementType.WIDGET_BELL]: (el, config, _opts, cl) =>
    applyBellWidget(el, config as BellCountdownWidgetConfig, cl),
};

export function isWidgetElement(obj: FabricObjectBase): boolean {
  return isWidgetKind(obj.data?.elementType as string | undefined);
}

export function renderWidgetElement(
  obj: FabricObjectBase,
  opts: RenderOptions,
): HTMLElement {
  const el = document.createElement('div');
  el.dataset.rendererType = 'widget';
  el.dataset.widgetType = String(obj.data?.elementType ?? '');
  patchWidgetElement(el, obj, opts);
  return el;
}

export function patchWidgetElement(
  el: HTMLElement,
  obj: FabricObjectBase,
  opts: RenderOptions,
): void {
  const box = resolveBox(obj);
  applyBox(el, box);
  el.style.boxSizing = 'border-box';
  const kind = String(obj.data?.elementType ?? '');
  el.dataset.widgetType = kind;
  const config = obj.data?.config ?? {};

  if (isWidgetKind(kind)) {
    WIDGET_RENDERERS[kind as WidgetKind](el, config, opts, cleanups);
  } else {
    el.textContent = `Unsupported widget: ${kind}`;
    el.style.color = '#f87171';
  }
}

export function disposeWidgetElement(el: HTMLElement): void {
  runCleanup(cleanups, el);
  el.replaceChildren();
}
