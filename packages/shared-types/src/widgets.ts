import { ElementType } from './enums';

export interface ClockWidgetConfig {
  timeFormat: '12h' | '24h';
  showSeconds: boolean;
  showDate: boolean;
  timezone: string;
  fontFamily?: string;
  color?: string;
}

export interface WeatherWidgetConfig {
  latitude: number;
  longitude: number;
  units: 'metric' | 'imperial';
  locationLabel: string;
  refreshMs?: number;
  color?: string;
}

export interface RssWidgetConfig {
  feedUrl: string;
  maxItems: number;
  itemRotationMs: number;
  refreshMs?: number;
  showImages?: boolean;
  color?: string;
}

export interface QrWidgetConfig {
  text: string;
  foregroundColor?: string;
  backgroundColor?: string;
  errorCorrection?: 'L' | 'M' | 'Q' | 'H';
}

export interface HtmlWidgetConfig {
  html: string;
  allowScripts: boolean;
}

export interface CountdownWidgetConfig {
  targetDate: string;
  showDays: boolean;
  showHours: boolean;
  showMinutes: boolean;
  showSeconds: boolean;
  expiredMessage: string;
  label?: string;
  color?: string;
}

/**
 * FX / exchange-rate widget — renders the current rate for one currency
 * pair. The API layer proxies a free exchange-rate provider and caches;
 * the renderer just lays out the returned `FxRateData`.
 */
export interface FxWidgetConfig {
  /** ISO 4217 base currency, e.g. `USD`. */
  baseCurrency: string;
  /** ISO 4217 quote currency, e.g. `EUR`. */
  quoteCurrency: string;
  /** Optional display label; falls back to `BASE → QUOTE`. */
  label?: string;
  refreshMs?: number;
  color?: string;
}

/**
 * Social widget — renders a card built from a public URL's OpenGraph /
 * Twitter Card metadata. The API layer does the scraping; the renderer
 * just lays out the returned `SocialCardData`.
 */
export interface SocialWidgetConfig {
  kind: 'social';
  url: string;
  style?: 'compact' | 'full';
}

export interface SocialCardData {
  url: string;
  title: string | null;
  description: string | null;
  imageUrl: string | null;
  siteName: string | null;
  author: string | null;
  fetchedAt: string;
}

/**
 * Calendar widget — renders the next N upcoming events from a public
 * iCalendar (.ics) feed. The API layer parses the feed; the renderer
 * only lays out `CalendarFeedData`.
 */
export interface CalendarWidgetConfig {
  kind: 'calendar';
  icalUrl: string;
  upcomingCount: number;
}

export interface CalendarEventData {
  uid: string;
  summary: string;
  description: string | null;
  start: string;
  end: string | null;
  location: string | null;
}

export interface CalendarFeedData {
  events: CalendarEventData[];
  fetchedAt: string;
  sourceUrl: string;
}

// ────────────────────────────────────────────────────────────
// P1c — Live data sources (BI / dashboards)
// ────────────────────────────────────────────────────────────

/**
 * How a live data source is fetched and parsed by the widget data proxy
 * (`GET /v1/widgets/data/data-source`). All three accept ONLY public
 * http(s) URLs (a Google Sheets "Publish to web" CSV link, a public CSV
 * file, or a public JSON endpoint) — the proxy is SSRF-guarded and never
 * carries a credential, so the value is safe to serialize into a design
 * that fans out to every player.
 *
 *   - `sheet` — a Google Sheets "Publish to web → CSV" URL. Parsed as CSV.
 *   - `csv`   — any public CSV file URL. Parsed as CSV.
 *   - `json`  — a public JSON endpoint. `rowsPath` selects the row array;
 *               `fields` maps object keys → columns.
 */
export type DataSourceKind = 'sheet' | 'csv' | 'json';

/**
 * JSON field → column mapping. `field` is the source object key; `label`
 * is the column header shown on screen (defaults to `field`).
 */
export interface DataSourceFieldMapping {
  field: string;
  label?: string;
}

/**
 * Declarative description of a live data source. Shared by the upgraded
 * table widget and the chart widget; the proxy resolves it to
 * {@link DataSourceData}.
 */
export interface DataSourceConfig {
  kind: DataSourceKind;
  /** Public http(s) URL of the sheet / CSV / JSON. */
  url: string;
  /**
   * P1c managed auth — reference a SAVED data source (the `data_sources`
   * registry) by id INSTEAD of an inline public `url`. When set, the widget
   * proxy resolves the saved source server-side (URL + field mapping + the
   * DECRYPTED auth header) — so an authenticated endpoint can drive a widget
   * without the secret ever being serialized into the design. `url` is ignored
   * when `dataSourceId` is present.
   */
  dataSourceId?: string;
  /**
   * JSON only — dot-path to the array of row objects in the response
   * (e.g. `"data.rows"`). Absent / empty ⇒ the response root IS the array.
   */
  rowsPath?: string;
  /**
   * JSON only — ordered field → column mapping. Absent ⇒ the union of the
   * first row's keys (in first-seen order) becomes the columns.
   */
  fields?: DataSourceFieldMapping[];
  /** CSV / sheet only — treat the first parsed row as the header. Default true. */
  hasHeader?: boolean;
  /** Cap on rows fetched/rendered (1..1000). Default 100. */
  maxRows?: number;
}

/**
 * Normalized tabular payload returned by the data-source proxy. Always a
 * rectangular grid of strings: `columns` is the header (may be empty when
 * the source has no header), `rows` are the body cells. The renderer lays
 * this out as a table or charts the chosen columns.
 */
export interface DataSourceData {
  columns: string[];
  rows: string[][];
  fetchedAt: string;
  /** Total rows the source returned before `maxRows` truncation, when known. */
  totalRows?: number;
}

/**
 * P1c managed-auth — a saved entry in the org's `data_sources` registry, as
 * surfaced to the designer's "Saved data source" picker. The secret is NEVER
 * included; `hasSecret` + `secretHint` describe it without exposing it.
 */
export interface SavedDataSourceSummary {
  id: string;
  name: string;
  kind: DataSourceKind;
  url: string;
  rowsPath?: string | null;
  fields?: DataSourceFieldMapping[] | null;
  hasHeader: boolean;
  maxRows: number;
  /** 'none' | 'bearer' | 'header' (mirror of DataSourceAuthType, kept as a string for the FE). */
  authType: string;
  authHeaderName?: string | null;
  hasSecret: boolean;
  secretHint?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Table widget — renders a styled HTML table. Two modes:
 *
 *   - **Static** (legacy, unchanged): `csv` holds an inline CSV string the
 *     renderer parses client-side.
 *   - **Live**: when `dataSource` is set the renderer fetches rows from the
 *     widget data proxy on `refreshMs` cadence and renders those, IGNORING
 *     `csv`. Removing the data source falls back to the static `csv`.
 */
export interface TableWidgetConfig {
  kind: 'table';
  csv: string;
  hasHeader: boolean;
  alternateRowBackground: boolean;
  headerBackground?: string;
  textColor?: string;
  /** Live data source. When set, supersedes `csv`. */
  dataSource?: DataSourceConfig;
  /** Live refresh cadence (ms). Default 300000 (5 min). Only used with `dataSource`. */
  refreshMs?: number;
}

/**
 * Chart widget — renders a bar / line / pie chart as inline SVG (no chart
 * library: the renderer hand-draws the SVG so it stays dependency-free and
 * identical in the designer and the player). Data comes from a live
 * {@link DataSourceConfig} or, when absent, the inline `csv` fallback so a
 * freshly-dropped chart shows something immediately.
 *
 * `labelColumn` selects the category-label column, `valueColumn` the
 * numeric-series column (0-based indices into the resolved grid).
 */
export type ChartType = 'bar' | 'line' | 'pie';

export interface ChartWidgetConfig {
  kind: 'chart';
  chartType: ChartType;
  /** Live data source (same proxy as the table widget). Absent ⇒ inline `csv`. */
  dataSource?: DataSourceConfig;
  /** Inline fallback CSV used when no `dataSource` is configured. */
  csv?: string;
  /** Treat the first row of resolved data as a header (skipped from plotting). Default true. */
  hasHeader?: boolean;
  /** 0-based index of the label column. Default 0. */
  labelColumn?: number;
  /** 0-based index of the numeric value column. Default 1. */
  valueColumn?: number;
  /** Optional chart title rendered above the plot. */
  title?: string;
  /** Primary series colour (hex). Pie slices derive a palette from it. */
  color?: string;
  /** Show the numeric value as a label on each bar/point/slice. Default true. */
  showValues?: boolean;
  /** Live refresh cadence (ms). Default 300000 (5 min). Only used with `dataSource`. */
  refreshMs?: number;
}

/**
 * Queue / "now serving" widget — a service-desk board that calls the current
 * ticket to its destination, with a short list of recent calls beneath it.
 * Data comes from a live {@link DataSourceConfig} (the same SSRF-guarded proxy
 * as table/chart) or, when absent, the inline `csv` fallback so a freshly
 * dropped widget shows believable rows immediately.
 *
 * `ticketColumn` selects the ticket/number column and `destinationColumn` the
 * place to go (e.g. "Room 4"); the FIRST data row is treated as the current
 * call. Deliberately TICKET-ONLY by convention — there is no name column — so a
 * clinic board never displays a patient name. Polls fast (15s default) because
 * queues move quickly, and flashes the current call when it changes.
 */
export interface QueueWidgetConfig {
  kind: 'queue';
  /** Live data source (same proxy as table/chart). Absent ⇒ inline `csv`. */
  dataSource?: DataSourceConfig;
  /** Inline fallback CSV (`ticket,destination` rows) for an instant-on preview. */
  csv?: string;
  /** Treat the first row of resolved data as a header. Default true. */
  hasHeader?: boolean;
  /** 0-based index of the ticket/number column. Default 0. */
  ticketColumn?: number;
  /** 0-based index of the destination column (e.g. "Room 4"). Default 1. */
  destinationColumn?: number;
  /** Heading above the board. Default "Now serving". */
  title?: string;
  /** How many recent calls to list beneath the current one. Default 4. */
  recentCount?: number;
  /** Accent colour for the current-call highlight (hex). */
  accentColor?: string;
  /** Text colour (hex). */
  textColor?: string;
  /** Flash the current call when the ticket changes. Default true. */
  flashOnChange?: boolean;
  /** Live refresh cadence (ms). Default 15000 (15s). Only used with `dataSource`. */
  refreshMs?: number;
}

/**
 * Menu-board widget — a restaurant/café board rendered from a live
 * {@link DataSourceConfig} (the same SSRF-guarded proxy as table/chart/queue)
 * or an inline `csv` fallback. Rows are grouped under section headers and laid
 * out as a styled menu (item name left, price right) — distinct from the plain
 * grid the table widget draws. A non-empty cell in the sold-out column strikes
 * the item through and tags it "86" (kitchen slang for out-of-stock).
 *
 * Columns are addressed by 0-based index into the resolved grid; set an index
 * to a negative value (or omit it) to disable that column. Time-of-day
 * (daypart) filtering is a planned follow-up — v1 shows the full board.
 */
export interface MenuBoardWidgetConfig {
  kind: 'menu';
  /** Live data source (same proxy as table/chart/queue). Absent ⇒ inline `csv`. */
  dataSource?: DataSourceConfig;
  /** Inline fallback CSV for an instant-on preview. */
  csv?: string;
  /** Treat the first row of resolved data as a header. Default true. */
  hasHeader?: boolean;
  /** 0-based index of the section/category column. Negative/absent ⇒ flat list. Default 0. */
  sectionColumn?: number;
  /** 0-based index of the item-name column. Default 1. */
  nameColumn?: number;
  /** 0-based index of the price column. Negative/absent ⇒ no price. Default 2. */
  priceColumn?: number;
  /** 0-based index of the description column. Negative/absent ⇒ none. Default 3. */
  descriptionColumn?: number;
  /** 0-based index of the sold-out column (non-empty cell ⇒ "86"). Negative/absent ⇒ none. Default 4. */
  soldOutColumn?: number;
  /** Optional board heading. */
  title?: string;
  /** Price prefix, e.g. "$" / "€". */
  currency?: string;
  /** Accent colour for section headers + prices (hex). */
  accentColor?: string;
  /** Text colour (hex). */
  textColor?: string;
  /** Live refresh cadence (ms). Default 300000 (5 min). Only used with `dataSource`. */
  refreshMs?: number;
}

/**
 * Room-status door panel — answers "is this room free right now, and until
 * when?" for meeting-room / office signage. Two data modes mirror the other
 * data-driven widgets:
 *   - **Live**: an iCalendar (`.ics`) URL. The renderer fetches via the
 *     SSRF-guarded calendar proxy with `includeOngoing=true` so a meeting
 *     that is happening NOW (started in the past, not yet ended) is known.
 *   - **Inline**: a small CSV of today's bookings (`start,end,title`), so a
 *     freshly-dropped panel reads as a real door sign with no network.
 *
 * Status is computed client-side against the current time: an event covering
 * "now" ⇒ busy (until its end); otherwise free (until the next event, or for
 * the rest of the day).
 */
export interface RoomStatusWidgetConfig {
  kind: 'room';
  /** Live iCalendar (.ics) URL. Absent/empty ⇒ inline `bookings`. */
  icalUrl?: string;
  /** Inline fallback CSV `start,end,title` (times `HH:MM` today, or ISO). */
  bookings?: string;
  /** Treat the first row of inline `bookings` as a header. Default true. */
  hasHeader?: boolean;
  /** Door-panel room name shown above the status. */
  roomName?: string;
  /** Label when the room is free. Default "Available". */
  freeLabel?: string;
  /** Label when the room is busy. Default "In use". */
  busyLabel?: string;
  /** Accent colour for the free state (hex). */
  freeColor?: string;
  /** Accent colour for the busy state (hex). */
  busyColor?: string;
  /** Text colour (hex). */
  textColor?: string;
  /** Live refresh cadence (ms). Default 60000 (1 min). Only used with `icalUrl`. */
  refreshMs?: number;
}

/**
 * Bell-countdown widget — a period-aware countdown for schools / gyms. The
 * operator gives an inline daily **schedule** of bell boundaries (one
 * `time,label` per line, `HH:MM`); the renderer shows the current period and a
 * live count-down to the next boundary, ticking every second. Once the last
 * bell has passed it rolls over to tomorrow's first bell, so the board always
 * shows a live countdown. Entirely client-side — no API, no feed.
 */
export interface BellCountdownWidgetConfig {
  kind: 'bell';
  /** Inline CSV `time,label` (one bell boundary per line; `HH:MM`). */
  schedule: string;
  /** Treat the first row of `schedule` as a header. Default true. */
  hasHeader?: boolean;
  /** Optional heading above the countdown. */
  title?: string;
  /** Prefix for the current-period line. Default "Now". */
  nowPrefix?: string;
  /** Prefix for the next-bell line. Default "until". */
  untilPrefix?: string;
  /** Accent colour for the countdown digits (hex). */
  accentColor?: string;
  /** Text colour (hex). */
  textColor?: string;
}

export type WidgetConfig =
  | ClockWidgetConfig
  | WeatherWidgetConfig
  | RssWidgetConfig
  | QrWidgetConfig
  | HtmlWidgetConfig
  | CountdownWidgetConfig
  | SocialWidgetConfig
  | CalendarWidgetConfig
  | TableWidgetConfig
  | ChartWidgetConfig
  | QueueWidgetConfig
  | MenuBoardWidgetConfig
  | RoomStatusWidgetConfig
  | BellCountdownWidgetConfig
  | FxWidgetConfig;

export const CLOCK_DEFAULT_CONFIG: ClockWidgetConfig = {
  timeFormat: '24h',
  showSeconds: false,
  showDate: true,
  timezone: 'local',
};

export const WEATHER_DEFAULT_CONFIG: WeatherWidgetConfig = {
  latitude: 41.0082,
  longitude: 28.9784,
  units: 'metric',
  locationLabel: 'Istanbul',
  refreshMs: 600_000,
};

export const RSS_DEFAULT_CONFIG: RssWidgetConfig = {
  feedUrl: 'https://hnrss.org/frontpage',
  maxItems: 5,
  itemRotationMs: 5000,
  refreshMs: 900_000,
  showImages: false,
};

export const QR_DEFAULT_CONFIG: QrWidgetConfig = {
  text: 'https://vewport.local',
  foregroundColor: '#000000',
  backgroundColor: '#ffffff',
  errorCorrection: 'M',
};

export const HTML_DEFAULT_CONFIG: HtmlWidgetConfig = {
  html: '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-family:sans-serif;color:#fff;background:#1f2937;">Custom HTML</div>',
  allowScripts: false,
};

export const COUNTDOWN_DEFAULT_CONFIG: CountdownWidgetConfig = {
  targetDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  showDays: true,
  showHours: true,
  showMinutes: true,
  showSeconds: true,
  expiredMessage: "Time's up!",
  label: 'Event starts in',
};

export const FX_DEFAULT_CONFIG: FxWidgetConfig = {
  baseCurrency: 'USD',
  quoteCurrency: 'EUR',
  refreshMs: 3_600_000,
};

/**
 * One currency pair's current rate, as returned by `/widgets/data/fx`.
 * `rate` is the amount of `quote` that one unit of `base` buys.
 */
export interface FxRateData {
  base: string;
  quote: string;
  rate: number;
  /** Date the rate was observed (provider's reference date, ISO 8601). */
  observedAt: string;
}

export interface WeatherData {
  temperature: number;
  windSpeed: number;
  weatherCode: number;
  weatherLabel: string;
  observedAt: string;
  location: string;
  units: 'metric' | 'imperial';
}

export interface RssItem {
  title: string;
  link: string;
  snippet: string;
  pubDate: string | null;
  imageUrl: string | null;
}

export interface RssFeedData {
  feedTitle: string;
  feedUrl: string;
  items: RssItem[];
  fetchedAt: string;
}

export const SOCIAL_DEFAULT_CONFIG: SocialWidgetConfig = {
  kind: 'social',
  url: 'https://vewport.com',
  style: 'full',
};

export const CALENDAR_DEFAULT_CONFIG: CalendarWidgetConfig = {
  kind: 'calendar',
  icalUrl: 'https://calendar.google.com/calendar/ical/example/public/basic.ics',
  upcomingCount: 5,
};

export const TABLE_DEFAULT_CONFIG: TableWidgetConfig = {
  kind: 'table',
  csv: 'name,role,team\nAlice,Designer,A\nBob,Engineer,B\nCarol,Manager,C',
  hasHeader: true,
  alternateRowBackground: true,
  headerBackground: '#27272a',
  textColor: '#e4e4e7',
  refreshMs: 300_000,
};

export const CHART_DEFAULT_CONFIG: ChartWidgetConfig = {
  kind: 'chart',
  chartType: 'bar',
  csv: 'Quarter,Revenue\nQ1,42\nQ2,55\nQ3,61\nQ4,78',
  hasHeader: true,
  labelColumn: 0,
  valueColumn: 1,
  title: 'Revenue by quarter',
  color: '#6366f1',
  showValues: true,
  refreshMs: 300_000,
};

export const QUEUE_DEFAULT_CONFIG: QueueWidgetConfig = {
  kind: 'queue',
  // Ticket-only by design — no name column. Believable rows so a freshly
  // dropped board shows something; the first row is the current call.
  csv: 'Ticket,Please go to\nA23,Room 4\nA24,Room 2\nB10,Reception\nA22,Room 1',
  hasHeader: true,
  ticketColumn: 0,
  destinationColumn: 1,
  title: 'Now serving',
  recentCount: 4,
  accentColor: '#10b981',
  textColor: '#e4e4e7',
  flashOnChange: true,
  refreshMs: 15_000,
};

export const MENU_BOARD_DEFAULT_CONFIG: MenuBoardWidgetConfig = {
  kind: 'menu',
  // Section,Item,Price,Description,86 — a believable café board so a freshly
  // dropped widget reads as a real menu; the Truffle Pasta row is sold out.
  csv:
    'Section,Item,Price,Description,86\n' +
    'Brunch,Avocado Toast,9,Sourdough · poached egg,\n' +
    'Brunch,Pancakes,8,Maple · seasonal berries,\n' +
    'Mains,Margherita,12,San Marzano · basil,\n' +
    'Mains,Truffle Pasta,16,Pecorino · black pepper,sold out\n' +
    'Drinks,Espresso,3,,\n' +
    'Drinks,House Lemonade,4,Pressed daily,',
  hasHeader: true,
  sectionColumn: 0,
  nameColumn: 1,
  priceColumn: 2,
  descriptionColumn: 3,
  soldOutColumn: 4,
  title: 'Menu',
  currency: '$',
  accentColor: '#f59e0b',
  textColor: '#f8fafc',
  refreshMs: 300_000,
};

export const ROOM_STATUS_DEFAULT_CONFIG: RoomStatusWidgetConfig = {
  kind: 'room',
  // A believable day of bookings so a freshly dropped panel reads as a real
  // door sign; status (free / in use) is computed against the current time.
  bookings:
    'Start,End,Title\n' +
    '09:00,09:30,Daily Standup\n' +
    '13:00,14:00,Design Review\n' +
    '16:00,17:00,Client Call',
  hasHeader: true,
  roomName: 'Meeting Room',
  freeLabel: 'Available',
  busyLabel: 'In use',
  freeColor: '#22c55e',
  busyColor: '#ef4444',
  textColor: '#f8fafc',
  refreshMs: 60_000,
};

export const BELL_COUNTDOWN_DEFAULT_CONFIG: BellCountdownWidgetConfig = {
  kind: 'bell',
  // A typical school day; the widget shows the current period + a live
  // count-down to the next bell, rolling to tomorrow once the day is done.
  schedule:
    'Time,Period\n' +
    '08:00,Period 1\n' +
    '08:50,Period 2\n' +
    '09:40,Break\n' +
    '10:00,Period 3\n' +
    '10:50,Period 4\n' +
    '11:40,Lunch\n' +
    '12:30,Period 5\n' +
    '13:20,Period 6\n' +
    '14:10,Dismissal',
  hasHeader: true,
  title: 'Bell schedule',
  nowPrefix: 'Now',
  untilPrefix: 'until',
  accentColor: '#6366f1',
  textColor: '#f8fafc',
};

// ────────────────────────────────────────────────────────────
// Central widget registry (dependency-free layer)
// ────────────────────────────────────────────────────────────

/**
 * The element types that are widgets. This is the SINGLE canonical list of
 * "which widgets exist" — every layer (design-engine presets/factories,
 * renderer dispatch, web palette/overlay/properties) keys an EXHAUSTIVE
 * `Record<WidgetKind, …>` off it, so TypeScript fails the build if a newly
 * added widget is missing from any layer instead of silently rendering an
 * "Unsupported widget" box. Adding a widget = one new `ElementType.WIDGET_*`
 * member here + one entry in each layer's record (all compiler-enforced).
 */
export type WidgetKind =
  | ElementType.WIDGET_CLOCK
  | ElementType.WIDGET_WEATHER
  | ElementType.WIDGET_RSS
  | ElementType.WIDGET_QR
  | ElementType.WIDGET_HTML
  | ElementType.WIDGET_COUNTDOWN
  | ElementType.WIDGET_SOCIAL
  | ElementType.WIDGET_CALENDAR
  | ElementType.WIDGET_TABLE
  | ElementType.WIDGET_FX
  | ElementType.WIDGET_CHART
  | ElementType.WIDGET_QUEUE
  | ElementType.WIDGET_MENU
  | ElementType.WIDGET_ROOM
  | ElementType.WIDGET_BELL;

/**
 * Design-time preset for a widget element: the default canvas box size, the
 * flat placeholder fill the Fabric rect shows in the designer (the real,
 * data-driven content only resolves on the player), the default element
 * name, and the default config the renderer reads. The hex `fill` is a
 * designer placeholder colour, not a theme token — it never reaches a
 * themed surface, so it stays a literal here (mirrors the other
 * `*_DEFAULT_CONFIG` literals in this file).
 */
export interface WidgetDescriptor {
  width: number;
  height: number;
  name: string;
  fill: string;
  defaultConfig: WidgetConfig;
}

/**
 * The one place a widget's design-time defaults live. `design-engine`'s
 * `PRESETS` and `WidgetElementType` derive from this; the renderer and web
 * catalogs derive their key sets from {@link WIDGET_KINDS}. `Record` over
 * the closed {@link WidgetKind} union makes the map exhaustive.
 */
export const WIDGET_DESCRIPTORS: Record<WidgetKind, WidgetDescriptor> = {
  [ElementType.WIDGET_CLOCK]: {
    width: 400,
    height: 120,
    name: 'Clock',
    fill: '#1e293b',
    defaultConfig: CLOCK_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_WEATHER]: {
    width: 360,
    height: 200,
    name: 'Weather',
    fill: '#0ea5e9',
    defaultConfig: WEATHER_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_RSS]: {
    width: 480,
    height: 360,
    name: 'RSS feed',
    fill: '#111827',
    defaultConfig: RSS_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_QR]: {
    width: 240,
    height: 240,
    name: 'QR code',
    fill: '#ffffff',
    defaultConfig: QR_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_HTML]: {
    width: 640,
    height: 360,
    name: 'HTML',
    fill: '#1f2937',
    defaultConfig: HTML_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_COUNTDOWN]: {
    width: 480,
    height: 160,
    name: 'Countdown',
    fill: '#111827',
    defaultConfig: COUNTDOWN_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_SOCIAL]: {
    width: 480,
    height: 360,
    name: 'Social card',
    fill: '#18181b',
    defaultConfig: SOCIAL_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_TABLE]: {
    width: 480,
    height: 320,
    name: 'Table',
    fill: '#111827',
    defaultConfig: TABLE_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_CALENDAR]: {
    width: 420,
    height: 360,
    name: 'Upcoming events',
    fill: '#111827',
    defaultConfig: CALENDAR_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_FX]: {
    width: 360,
    height: 200,
    name: 'Exchange rate',
    fill: '#0f766e',
    defaultConfig: FX_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_CHART]: {
    width: 520,
    height: 320,
    name: 'Chart',
    fill: '#111827',
    defaultConfig: CHART_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_QUEUE]: {
    width: 480,
    height: 320,
    name: 'Now serving',
    fill: '#06100c',
    defaultConfig: QUEUE_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_MENU]: {
    width: 520,
    height: 640,
    name: 'Menu',
    fill: '#1a1410',
    defaultConfig: MENU_BOARD_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_ROOM]: {
    width: 480,
    height: 480,
    name: 'Room status',
    fill: '#0f172a',
    defaultConfig: ROOM_STATUS_DEFAULT_CONFIG,
  },
  [ElementType.WIDGET_BELL]: {
    width: 480,
    height: 280,
    name: 'Bell countdown',
    fill: '#111827',
    defaultConfig: BELL_COUNTDOWN_DEFAULT_CONFIG,
  },
};

/**
 * Canonical ordered list of widget kinds, DERIVED from the exhaustive
 * {@link WIDGET_DESCRIPTORS}: its key order is the descriptor literal order,
 * which is the designer palette order. Because it is derived it can never
 * drift from the descriptor map — a new widget added to WIDGET_DESCRIPTORS
 * (compiler-forced, since the map is `Record<WidgetKind, …>`) automatically
 * appears here, and thus in the palette and the engine's factory loop.
 * Object key iteration order is insertion order for these string-enum keys.
 */
export const WIDGET_KINDS: readonly WidgetKind[] = Object.keys(
  WIDGET_DESCRIPTORS,
) as WidgetKind[];

const WIDGET_KIND_SET: ReadonlySet<string> = new Set<string>(WIDGET_KINDS);

/**
 * Type guard: is this element type one of the widget kinds? Replaces the
 * hand-maintained 12-clause `||` checks that previously lived in the web
 * designer and renderer.
 */
export function isWidgetKind(
  type: ElementType | string | undefined | null,
): type is WidgetKind {
  return typeof type === 'string' && WIDGET_KIND_SET.has(type);
}
