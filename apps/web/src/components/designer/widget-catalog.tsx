'use client';

import type { ComponentType } from 'react';
import {
  Banknote,
  BarChart3,
  Bell,
  BellRing,
  CalendarClock,
  CalendarDays,
  Clock,
  Cloud,
  CloudSun,
  Code,
  Code2,
  Hash,
  MessageSquare,
  QrCode,
  Rss,
  DoorClosed,
  Table as TableIcon,
  Table2,
  Timer,
  UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react';
import { ElementType, type WidgetKind } from '@vewport/shared-types';
import type { DesignEngine } from '@vewport/design-engine';

import type { ElementPanelItemId } from './designer-utils';
import { CalendarPropertiesSection } from './CalendarPropertiesSection';
import { ChartPropertiesSection } from './ChartPropertiesSection';
import { ClockPropertiesSection } from './ClockPropertiesSection';
import { CountdownPropertiesSection } from './CountdownPropertiesSection';
import { FxPropertiesSection } from './FxPropertiesSection';
import { HtmlPropertiesSection } from './HtmlPropertiesSection';
import { BellCountdownPropertiesSection } from './BellCountdownPropertiesSection';
import { MenuPropertiesSection } from './MenuPropertiesSection';
import { QrPropertiesSection } from './QrPropertiesSection';
import { RoomStatusPropertiesSection } from './RoomStatusPropertiesSection';
import { QueuePropertiesSection } from './QueuePropertiesSection';
import { RssPropertiesSection } from './RssPropertiesSection';
import { SocialPropertiesSection } from './SocialPropertiesSection';
import { TablePropertiesSection } from './TablePropertiesSection';
import { WeatherPropertiesSection } from './WeatherPropertiesSection';

/**
 * Props every widget property editor accepts. Kept here (next to the
 * catalog that references them) so a `Record<WidgetKind, …>` can type the
 * `PropertiesSection` field uniformly.
 */
export interface WidgetPropertiesProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

/**
 * Everything the web designer needs to PRESENT a widget kind, in one place:
 * the palette tile (label / description / source / icon + the drag-payload
 * item id), the design-time canvas overlay pill (a shorter label + its own
 * icon), and the right-panel property editor. Previously these three lived
 * in three separate hand-maintained lists (ElementPanel tiles,
 * WidgetLabelOverlay's WIDGET_META, WidgetPropertiesSection's switch) that
 * silently degraded when a new widget was missed in one of them.
 *
 * `WIDGET_CATALOG` below is `Record<WidgetKind, …>` over the closed widget
 * union, so the COMPILER now refuses to build if a new widget kind is
 * missing an entry. The shared {@link WIDGET_DESCRIPTORS} owns the
 * data-model side (default config + canvas preset); this owns the web UI
 * side.
 */
export interface WidgetCatalogEntry {
  /** Drag/drop + click-to-add panel item id (e.g. `widget.clock`). */
  itemId: ElementPanelItemId;
  /** Palette tile label. */
  paletteLabel: string;
  /** Palette hover-card description. */
  description: string;
  /** Palette hover-card "Source: …" line. */
  source: string;
  /** Palette tile icon. */
  PaletteIcon: LucideIcon;
  /** Shorter label shown on the design-time canvas overlay pill. */
  overlayLabel: string;
  /** Canvas overlay pill icon. */
  OverlayIcon: LucideIcon;
  /** The right-panel property editor for this widget. */
  PropertiesSection: ComponentType<WidgetPropertiesProps>;
}

export const WIDGET_CATALOG: Record<WidgetKind, WidgetCatalogEntry> = {
  [ElementType.WIDGET_CLOCK]: {
    itemId: 'widget.clock',
    paletteLabel: 'Clock',
    description:
      'Live wall-clock, updated every second. Pick 12/24-hour, with or without seconds, and choose the IANA timezone.',
    source: 'Source: device clock',
    PaletteIcon: Clock,
    overlayLabel: 'Clock',
    OverlayIcon: Clock,
    PropertiesSection: ClockPropertiesSection,
  },
  [ElementType.WIDGET_WEATHER]: {
    itemId: 'widget.weather',
    paletteLabel: 'Weather',
    description:
      'Current conditions and forecast for any city, refreshed every 15 minutes with offline cache.',
    source: 'Source: OpenWeather API',
    PaletteIcon: Cloud,
    overlayLabel: 'Weather',
    OverlayIcon: CloudSun,
    PropertiesSection: WeatherPropertiesSection,
  },
  [ElementType.WIDGET_RSS]: {
    itemId: 'widget.rss',
    paletteLabel: 'RSS',
    description:
      'Rotating ticker of headlines from any public RSS / Atom feed. Re-polls every 10 minutes.',
    source: 'Source: any RSS / Atom URL',
    PaletteIcon: Rss,
    overlayLabel: 'RSS feed',
    OverlayIcon: Rss,
    PropertiesSection: RssPropertiesSection,
  },
  [ElementType.WIDGET_QR]: {
    itemId: 'widget.qr',
    paletteLabel: 'QR code',
    description:
      'High-contrast QR for any URL, vCard or plain text. Re-rendered locally — no network.',
    source: 'Source: inline content',
    PaletteIcon: QrCode,
    overlayLabel: 'QR code',
    OverlayIcon: QrCode,
    PropertiesSection: QrPropertiesSection,
  },
  [ElementType.WIDGET_HTML]: {
    itemId: 'widget.html',
    paletteLabel: 'HTML',
    description:
      'Embed any URL inside a sandboxed iframe. Useful for dashboards, status pages, or third-party embeds.',
    source: 'Source: external URL',
    PaletteIcon: Code,
    overlayLabel: 'HTML',
    OverlayIcon: Code2,
    PropertiesSection: HtmlPropertiesSection,
  },
  [ElementType.WIDGET_COUNTDOWN]: {
    itemId: 'widget.countdown',
    paletteLabel: 'Countdown',
    description:
      'Live count-down (or count-up) to a target date/time. Useful for events, store openings, or shift starts.',
    source: 'Source: inline target time',
    PaletteIcon: Timer,
    overlayLabel: 'Countdown',
    OverlayIcon: Timer,
    PropertiesSection: CountdownPropertiesSection,
  },
  [ElementType.WIDGET_SOCIAL]: {
    itemId: 'widget.social',
    paletteLabel: 'Social',
    description:
      'Renders a single public post as a clean card — image, title, description, source domain — refreshed every 15 minutes.',
    source: 'Source: any public post URL',
    PaletteIcon: MessageSquare,
    overlayLabel: 'Social',
    OverlayIcon: Hash,
    PropertiesSection: SocialPropertiesSection,
  },
  [ElementType.WIDGET_TABLE]: {
    itemId: 'widget.table',
    paletteLabel: 'Table',
    description:
      'Live table from a Google Sheet (Publish to web → CSV), a public CSV, or a JSON URL — refreshed on a cadence. Or paste static CSV inline.',
    source: 'Source: Google Sheet / CSV / JSON URL',
    PaletteIcon: TableIcon,
    overlayLabel: 'Table',
    OverlayIcon: Table2,
    PropertiesSection: TablePropertiesSection,
  },
  [ElementType.WIDGET_CALENDAR]: {
    itemId: 'widget.calendar',
    paletteLabel: 'Calendar',
    description:
      'Upcoming events from any iCal feed. Configurable look-ahead window and event count.',
    source: 'Source: iCal (.ics) URL',
    PaletteIcon: CalendarDays,
    overlayLabel: 'Events',
    OverlayIcon: CalendarClock,
    PropertiesSection: CalendarPropertiesSection,
  },
  [ElementType.WIDGET_FX]: {
    itemId: 'widget.fx',
    paletteLabel: 'FX rate',
    description:
      'Live exchange rate between two currencies, with delta vs. yesterday. Refreshed every 30 minutes.',
    source: 'Source: ECB rates feed',
    PaletteIcon: Banknote,
    overlayLabel: 'Exchange rate',
    OverlayIcon: Banknote,
    PropertiesSection: FxPropertiesSection,
  },
  [ElementType.WIDGET_CHART]: {
    itemId: 'widget.chart',
    paletteLabel: 'Chart',
    description:
      'Bar, line, or pie chart from a live data source (Google Sheet / CSV / JSON URL) or inline CSV. Pick the label and value columns; refreshed on a cadence.',
    source: 'Source: Google Sheet / CSV / JSON URL',
    PaletteIcon: BarChart3,
    overlayLabel: 'Chart',
    OverlayIcon: BarChart3,
    PropertiesSection: ChartPropertiesSection,
  },
  [ElementType.WIDGET_QUEUE]: {
    itemId: 'widget.queue',
    paletteLabel: 'Now serving',
    description:
      'A now-serving / queue board — calls the current ticket to its destination with a list of recent calls. Ticket-only (no names). Updates fast from a live sheet or inline CSV.',
    source: 'Source: Google Sheet / CSV / JSON URL',
    PaletteIcon: BellRing,
    overlayLabel: 'Now serving',
    OverlayIcon: BellRing,
    PropertiesSection: QueuePropertiesSection,
  },
  [ElementType.WIDGET_MENU]: {
    itemId: 'widget.menu',
    paletteLabel: 'Menu',
    description:
      'A restaurant / café menu board — sections, items, prices and descriptions from a live sheet or inline CSV. Sold-out items are struck through and tagged “86”.',
    source: 'Source: Google Sheet / CSV / JSON URL',
    PaletteIcon: UtensilsCrossed,
    overlayLabel: 'Menu',
    OverlayIcon: UtensilsCrossed,
    PropertiesSection: MenuPropertiesSection,
  },
  [ElementType.WIDGET_ROOM]: {
    itemId: 'widget.room',
    paletteLabel: 'Room status',
    description:
      'A meeting-room door panel — shows free / in use right now (and until when) from a live calendar feed, or an inline list of today’s bookings.',
    source: 'Source: iCal (.ics) URL or inline',
    PaletteIcon: DoorClosed,
    overlayLabel: 'Room status',
    OverlayIcon: DoorClosed,
    PropertiesSection: RoomStatusPropertiesSection,
  },
  [ElementType.WIDGET_BELL]: {
    itemId: 'widget.bell',
    paletteLabel: 'Bell countdown',
    description:
      'A period-aware countdown for schools / gyms — shows the current period and a live count-down to the next bell on a daily schedule, rolling to tomorrow once the day is done.',
    source: 'Source: inline schedule',
    PaletteIcon: Bell,
    overlayLabel: 'Bell',
    OverlayIcon: Bell,
    PropertiesSection: BellCountdownPropertiesSection,
  },
};
