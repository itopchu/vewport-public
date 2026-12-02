import { randomUUID } from 'node:crypto';
import {
  CALENDAR_DEFAULT_CONFIG,
  CLOCK_DEFAULT_CONFIG,
  COUNTDOWN_DEFAULT_CONFIG,
  DESIGN_DATA_VERSION,
  DESIGN_ENGINE_VERSION,
  ElementType,
  OnboardingGoal,
  OnboardingUseCase,
  OrgPlan,
  QR_DEFAULT_CONFIG,
  TABLE_DEFAULT_CONFIG,
  WEATHER_DEFAULT_CONFIG,
  WIDGET_DESCRIPTORS,
  type DesignData,
  type LayerNode,
  type WidgetConfig,
  type WidgetKind,
} from '@vewport/shared-types';

/**
 * The data catalog that turns a newcomer's three welcome answers
 * (use-case / goal / screen-scale) into a concrete, plan-sized blueprint for
 * the tailored sample workspace. The OnboardingService consumes a blueprint
 * and persists it as real (but `isSample = true`) Designs → auto-Compositions →
 * Playlist → Screen, so the owner sees the full Media→Design→Playlist→Screen
 * pipeline already wired together and can edit or clear it.
 *
 * Everything here is pure data + a deterministic canvas builder — no I/O — so
 * it is trivially unit-testable and safe to evolve. Keep it aligned with the
 * `use-cases.md` user guide (CLAUDE.md Rule 11).
 */

/**
 * A live widget to embed into a seeded design — the ingredient that makes a
 * tailored sample feel ALIVE on first pair (a ticking countdown, a clock, a
 * menu/now-serving table, an events calendar) rather than a static slide.
 * Each variant resolves to one of the renderer's existing widget elements via
 * `widgetConfigFor` / `widgetElementType` — no new widget code, pure reuse.
 */
export type SampleWidgetSpec =
  | { readonly kind: 'clock' }
  | { readonly kind: 'countdown'; readonly label: string }
  | { readonly kind: 'qr'; readonly text: string }
  | { readonly kind: 'table'; readonly csv: string }
  | { readonly kind: 'weather'; readonly locationLabel: string }
  | { readonly kind: 'calendar'; readonly icalUrl?: string };

/** A single seeded design: a real, editable canvas the owner learns from. */
export interface SampleDesignSpec {
  /** Stable key used to build the design name; not shown verbatim. */
  readonly name: string;
  readonly headline: string;
  readonly sub: string;
  readonly width: number;
  readonly height: number;
  /**
   * An optional live widget embedded into this design. When present the seed
   * is genuinely alive (client-computed clock/countdown, or a data-bound
   * table/calendar the owner edits), not a flat slide.
   */
  readonly widget?: SampleWidgetSpec;
}

/**
 * A real seeded schedule rule, persisted as a `schedules` row bound to the
 * sample screen so the workspace actually FLIPS by time (e.g. open-hours →
 * after-hours SLEEP) on first run, instead of merely claiming to in copy.
 * Times are tenant-local wall-clock `HH:mm`. `content: 'playlist'` points at
 * the seeded sample playlist; `content: 'sleep'` blanks the screen.
 */
export interface SampleScheduleSpec {
  readonly name: string;
  readonly content: 'playlist' | 'sleep';
  /** Daily recurrence window in tenant-local time (`HH:mm`), inclusive start. */
  readonly startTimeOfDay: string;
  readonly endTimeOfDay: string;
  readonly priority: number;
}

/** The full resolved plan for one seed run. */
export interface SampleBlueprint {
  readonly designs: readonly SampleDesignSpec[];
  /** One screen name per placeholder screen to create (already plan-capped). */
  readonly screenNames: readonly string[];
  readonly playlistName: string;
  readonly playlistItemDurationSeconds: number;
  /** A tinted background wash + accent identity for this vertical's canvases. */
  readonly background: string;
  readonly accent: string;
  /** The video-wall name (per-vertical, so the seed reads as theirs). */
  readonly videoWallName: string;
  /**
   * Real schedule rules to persist against the sample screen so the workspace
   * demonstrably flips by time. Empty for verticals where a time demo adds
   * nothing.
   */
  readonly schedules: readonly SampleScheduleSpec[];
}

const DEFAULT_W = 1920;
const DEFAULT_H = 1080;

/** Per-use-case visual identity + the location a sample screen represents. */
interface UseCaseProfile {
  readonly label: string;
  readonly bg: string;
  readonly accent: string;
  readonly screenName: string;
  readonly videoWallName: string;
  readonly baseDesigns: readonly Omit<SampleDesignSpec, 'width' | 'height'>[];
  /** Real schedule rules seeded against the sample screen (see SampleScheduleSpec). */
  readonly schedules: readonly SampleScheduleSpec[];
}

/**
 * A canonical open-hours pattern: the sample playlist plays during the day, the
 * screen rests (SLEEP) overnight — two non-overlapping DAILY windows so the
 * seeded workspace visibly flips itself. Times are tenant-local `HH:mm`.
 */
function businessHours(
  open: string,
  close: string,
): readonly SampleScheduleSpec[] {
  return [
    {
      name: 'Open hours',
      content: 'playlist',
      startTimeOfDay: open,
      endTimeOfDay: close,
      priority: 50,
    },
    {
      name: 'After hours — screen rests',
      content: 'sleep',
      startTimeOfDay: close,
      endTimeOfDay: open,
      priority: 50,
    },
  ];
}

const USE_CASE_PROFILES: Record<OnboardingUseCase, UseCaseProfile> = {
  [OnboardingUseCase.RETAIL]: {
    label: 'Retail',
    bg: '#0B0B10',
    accent: '#F43F5E',
    screenName: 'Store Front Display',
    videoWallName: 'Store front video wall',
    baseDesigns: [
      { name: 'Welcome', headline: 'Welcome in', sub: 'New arrivals are in store now.' },
      {
        name: 'Featured',
        headline: 'Featured this week',
        sub: 'Edit this list with your own offers.',
        widget: {
          kind: 'table',
          csv:
            'Offer,Detail\n' +
            'New arrivals,In store now\n' +
            'Members,Extra 10% off\n' +
            'Thursday,Open late until 21:00',
        },
      },
      {
        name: 'Opening hours',
        headline: 'Open daily 9–21',
        sub: 'Late night Thursdays until 21:00.',
        widget: { kind: 'clock' },
      },
    ],
    schedules: businessHours('09:00', '21:00'),
  },
  [OnboardingUseCase.HOSPITALITY]: {
    label: 'Hospitality',
    bg: '#120B08',
    accent: '#F59E0B',
    screenName: 'Lobby Display',
    videoWallName: 'Lobby video wall',
    baseDesigns: [
      {
        name: 'Welcome',
        headline: 'Welcome',
        sub: 'Enjoy your stay with us.',
        widget: { kind: 'weather', locationLabel: 'Reception' },
      },
      {
        name: "Today's menu",
        headline: "Today's menu",
        sub: 'Edit items and prices — changes publish instantly.',
        widget: {
          kind: 'table',
          csv:
            'Dish,Price\n' +
            'Grilled salmon,€24\n' +
            'Wild mushroom risotto,€18\n' +
            'House burger,€16\n' +
            'Tiramisu,€8',
        },
      },
      {
        name: 'Amenities',
        headline: 'Pool · Spa · Gym',
        sub: 'Open 06:00 – 23:00 daily.',
        widget: { kind: 'clock' },
      },
    ],
    schedules: [],
  },
  [OnboardingUseCase.OFFICE]: {
    label: 'Office',
    bg: '#0A0C12',
    accent: '#4F46E5',
    screenName: 'Reception Display',
    videoWallName: 'Reception video wall',
    baseDesigns: [
      { name: 'Welcome', headline: 'Welcome to the team', sub: 'Please check in at reception.' },
      {
        name: 'Meeting rooms',
        headline: "Today's bookings",
        sub: 'Connect your room calendar to go live.',
        widget: { kind: 'calendar' },
      },
      {
        name: 'Notices',
        headline: 'This week at a glance',
        sub: 'Keep the team aligned on one screen.',
        widget: {
          kind: 'table',
          csv:
            'This week,—\n' +
            'Town hall,Friday 16:00\n' +
            'New joiners,3 this week\n' +
            'Office closed,Monday (holiday)',
        },
      },
    ],
    schedules: businessHours('07:00', '19:00'),
  },
  [OnboardingUseCase.HEALTHCARE]: {
    label: 'Healthcare',
    bg: '#06100C',
    accent: '#10B981',
    screenName: 'Waiting Room Display',
    videoWallName: 'Waiting room video wall',
    baseDesigns: [
      {
        name: 'Welcome',
        headline: 'Welcome',
        sub: 'Please take a seat — you will be called shortly.',
      },
      {
        // The clinic signature: a now-serving board that calls patients by
        // TICKET NUMBER ONLY — never by name. The seeded CSV has no name
        // column by design (privacy default; keep it that way).
        name: 'Now serving',
        headline: 'Now serving',
        sub: 'Patients are called by ticket number — never by name.',
        widget: {
          kind: 'table',
          csv:
            'Now serving,Please go to\n' +
            'A23,Room 4\n' +
            'A24,Room 2\n' +
            'B10,Reception',
        },
      },
      {
        name: 'Hours',
        headline: 'Open 08:00 – 18:00',
        sub: 'For emergencies dial the front desk.',
        widget: { kind: 'clock' },
      },
    ],
    schedules: businessHours('08:00', '18:00'),
  },
  [OnboardingUseCase.EDUCATION]: {
    label: 'Education',
    bg: '#080C14',
    accent: '#3B82F6',
    screenName: 'Hallway Display',
    videoWallName: 'Hallway video wall',
    baseDesigns: [
      { name: 'Welcome', headline: 'Welcome back', sub: 'Have a great semester.' },
      {
        name: "Today's schedule",
        headline: "Today's schedule",
        sub: 'Edit periods and rooms for your timetable.',
        widget: {
          kind: 'table',
          csv:
            'Period,Where\n' +
            'Assembly,10:30 · Main hall\n' +
            'Lunch,12:30 · Cafeteria\n' +
            'Clubs,15:30 · See noticeboard',
        },
      },
      {
        name: 'Notices',
        headline: 'Library open late',
        sub: 'Until 20:00 during exam week.',
        widget: {
          kind: 'table',
          csv:
            'Today,—\n' +
            'Picture day,Thursday\n' +
            'Library,Open until 20:00\n' +
            'Sports,Home game Friday',
        },
      },
    ],
    schedules: businessHours('07:00', '17:00'),
  },
  [OnboardingUseCase.EVENTS]: {
    label: 'Events',
    bg: '#0D0814',
    accent: '#A855F7',
    screenName: 'Entrance Display',
    videoWallName: 'Entrance video wall',
    baseDesigns: [
      {
        name: 'Welcome',
        headline: 'Welcome to the event',
        sub: 'Set your start time on this countdown.',
        widget: { kind: 'countdown', label: 'Doors open in' },
      },
      {
        name: 'Schedule',
        headline: "Today's sessions",
        sub: 'Connect your event calendar to go live.',
        widget: { kind: 'calendar' },
      },
      { name: 'Wayfinding', headline: 'Registration ahead', sub: 'Collect your badge to your right.' },
    ],
    schedules: [],
  },
  [OnboardingUseCase.OTHER]: {
    label: 'Vewport',
    bg: '#0B0B10',
    accent: '#6366F1',
    screenName: 'Main Display',
    videoWallName: 'Welcome video wall',
    baseDesigns: [
      { name: 'Welcome', headline: 'Welcome', sub: 'Your first screen, ready to edit.' },
      { name: 'Get started', headline: 'Make it yours', sub: 'Open this design to start editing.' },
      {
        name: 'Hours',
        headline: 'Open daily',
        sub: 'Update this with your own hours.',
        widget: { kind: 'clock' },
      },
    ],
    schedules: [],
  },
};

/** A goal-specific "lead" design placed first, so the seed speaks to the job. */
const GOAL_LEAD: Record<OnboardingGoal, Omit<SampleDesignSpec, 'width' | 'height'>> = {
  [OnboardingGoal.MENUS]: {
    name: 'Menu board',
    headline: "Today's menu",
    sub: 'Edit prices and items — changes publish instantly.',
    widget: {
      kind: 'table',
      csv:
        'Item,Price\n' +
        'House special,€14\n' +
        'Soup of the day,€7\n' +
        'Fresh lemonade,€4\n' +
        'Dessert of the day,€6',
    },
  },
  [OnboardingGoal.PROMOTIONS]: {
    name: 'Promotion',
    headline: 'Now 20% off',
    sub: 'Swap in your own offer — the countdown is live.',
    widget: { kind: 'countdown', label: 'Offer ends in' },
  },
  [OnboardingGoal.WAYFINDING]: {
    name: 'Wayfinding',
    headline: 'You are here',
    sub: 'Guide visitors with clear directions.',
  },
  [OnboardingGoal.INTERNAL_COMMS]: {
    name: 'Team update',
    headline: 'This week at a glance',
    sub: 'Keep your team aligned on one screen.',
    widget: {
      kind: 'table',
      csv:
        'This week,—\n' +
        'All-hands,Friday 16:00\n' +
        'Deadline,Project Atlas · Wed\n' +
        'Welcome,2 new joiners',
    },
  },
  [OnboardingGoal.ANNOUNCEMENTS]: {
    name: 'Announcement',
    headline: 'Big news',
    sub: 'Replace this with your announcement.',
  },
};

interface PlanSizing {
  readonly designs: number;
  readonly screens: number;
}

/**
 * How much to seed per plan. Designs are unlimited on every tier, so this is
 * about teaching volume, not quota — kept small so the workspace reads as a
 * curated example, not clutter. Sample screens are excluded from the screens
 * limit, so even FREE (cap 1) gets a placeholder without blocking its real one.
 */
function sizingForPlan(plan: OrgPlan): PlanSizing {
  switch (plan) {
    case OrgPlan.FREE:
      return { designs: 2, screens: 1 };
    case OrgPlan.STARTER:
      return { designs: 3, screens: 2 };
    case OrgPlan.PROFESSIONAL:
    case OrgPlan.CUSTOM:
    case OrgPlan.BUSINESS:
    case OrgPlan.ENTERPRISE:
      return { designs: 4, screens: 3 };
    default: {
      const _exhaustive: never = plan;
      return { designs: 2, screens: 1 };
    }
  }
}

/**
 * Resolve the welcome answers + the org's plan into a concrete blueprint.
 * Deterministic and side-effect free.
 *
 * `goals` is the (multi-select) goal answer in pick order — every selected
 * goal contributes its lead design, so an owner who picked "menus AND
 * promotions" sees both jobs represented. The plan sizing still bounds the
 * base-design fill, but never truncates a chosen goal's lead: the design
 * count is `max(sizing.designs, unique goals)`.
 */
export function resolveSampleBlueprint(
  useCase: OnboardingUseCase,
  goals: readonly OnboardingGoal[],
  plan: OrgPlan,
): SampleBlueprint {
  const profile = USE_CASE_PROFILES[useCase] ?? USE_CASE_PROFILES[OnboardingUseCase.OTHER];
  const sizing = sizingForPlan(plan);

  const uniqueGoals = [...new Set(goals)];
  const leads = (uniqueGoals.length > 0 ? uniqueGoals : [OnboardingGoal.ANNOUNCEMENTS]).map(
    (goal) => GOAL_LEAD[goal] ?? GOAL_LEAD[OnboardingGoal.ANNOUNCEMENTS],
  );
  const ordered: Omit<SampleDesignSpec, 'width' | 'height'>[] = [
    ...leads,
    ...profile.baseDesigns,
  ];

  const designs: SampleDesignSpec[] = ordered
    .slice(0, Math.max(1, sizing.designs, leads.length))
    .map((d) => ({ ...d, width: DEFAULT_W, height: DEFAULT_H }));

  const screenNames: string[] = [];
  for (let i = 0; i < Math.max(1, sizing.screens); i += 1) {
    screenNames.push(
      i === 0 ? profile.screenName : `${profile.screenName} ${i + 1}`,
    );
  }

  return {
    designs,
    screenNames,
    playlistName: `${profile.label} starter loop`,
    playlistItemDurationSeconds: 10,
    background: profile.bg,
    accent: profile.accent,
    videoWallName: profile.videoWallName,
    schedules: profile.schedules,
  };
}

/** The accent colour used for a given use-case (used by the canvas builder). */
export function accentForUseCase(useCase: OnboardingUseCase): string {
  return (USE_CASE_PROFILES[useCase] ?? USE_CASE_PROFILES[OnboardingUseCase.OTHER])
    .accent;
}

/** The background colour used for a given use-case. */
export function backgroundForUseCase(useCase: OnboardingUseCase): string {
  return (USE_CASE_PROFILES[useCase] ?? USE_CASE_PROFILES[OnboardingUseCase.OTHER])
    .bg;
}

/**
 * Build a real, renderable DesignData canvas for one tailored sample design: a
 * per-vertical accent WASH (the colour identity), a short accent band anchoring
 * the headline, headline + subline copy, and — when the spec carries one — an
 * embedded LIVE widget (clock/countdown/qr/table/weather/calendar) reusing the
 * same `data.config` shape the editor seeds, so the seed feels alive on first
 * pair rather than a static slide. Pure + deterministic given `nowIso`; object
 * ids are stable so the canvas is trivially unit-testable. When a widget is
 * present the headline/sub column narrows to the left half so they never
 * overlap the widget on the right.
 */
export function buildSampleCanvas(
  width: number,
  height: number,
  bg: string,
  headline: string,
  sub: string,
  accent: string,
  nowIso: string,
  widget?: SampleWidgetSpec,
): DesignData {
  const objects: Record<string, unknown>[] = [];
  const layers: LayerNode[] = [];
  const hasWidget = widget !== undefined;
  const copyWidth = hasWidget ? Math.round(width * 0.42) : Math.round(width * 0.78);

  // 1) Accent wash — a full-canvas tint that gives the vertical its identity.
  objects.push({
    type: 'rect',
    left: 0,
    top: 0,
    width,
    height,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: accent,
    opacity: 0.08,
    originX: 'left',
    originY: 'top',
    data: {
      id: 'sample-wash',
      layerName: 'Accent wash',
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({ id: 'sample-wash', type: ElementType.SHAPE, name: 'Accent wash', visible: true, locked: false });

  // 2) Short accent band anchoring the headline.
  objects.push({
    type: 'rect',
    left: Math.round(width * 0.06),
    top: Math.round(height * 0.30),
    width: Math.round(width * 0.05),
    height: Math.round(height * 0.012),
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: accent,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    data: {
      id: 'sample-band',
      layerName: 'Accent band',
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({ id: 'sample-band', type: ElementType.SHAPE, name: 'Accent band', visible: true, locked: false });

  // 3) Headline.
  objects.push({
    type: 'textbox',
    left: Math.round(width * 0.06),
    top: Math.round(height * 0.34),
    width: copyWidth,
    height: Math.round(height * 0.18),
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: '#FFFFFF',
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text: headline,
    fontFamily: 'Space Grotesk, Inter, system-ui, sans-serif',
    fontSize: Math.round(height / 12),
    fontWeight: '700',
    textAlign: 'left',
    lineHeight: 1.05,
    data: {
      id: 'sample-headline',
      layerName: 'Headline',
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({ id: 'sample-headline', type: ElementType.TEXT, name: 'Headline', visible: true, locked: false });

  // 4) Subline.
  objects.push({
    type: 'textbox',
    left: Math.round(width * 0.06),
    top: Math.round(height * 0.56),
    width: copyWidth,
    height: Math.round(height * 0.1),
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: '#A1A1AA',
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text: sub,
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: Math.round(height / 30),
    fontWeight: '500',
    textAlign: 'left',
    lineHeight: 1.2,
    data: {
      id: 'sample-sub',
      layerName: 'Subline',
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({ id: 'sample-sub', type: ElementType.TEXT, name: 'Subline', visible: true, locked: false });

  // 5) Optional embedded LIVE widget — the ingredient that makes it feel alive.
  if (widget) {
    const geom = widgetGeometry(widget);
    objects.push({
      type: 'rect',
      left: geom.left,
      top: geom.top,
      width: geom.width,
      height: geom.height,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      fill: 'rgba(9,9,16,0.55)',
      opacity: 1,
      originX: 'left',
      originY: 'top',
      data: {
        id: 'sample-widget',
        layerName: 'Live widget',
        elementType: widgetDataElementType(widget),
        layerVisible: true,
        layerLocked: false,
        config: widgetConfigFor(widget, nowIso),
      },
    });
    layers.push({
      id: 'sample-widget',
      type: widgetElementType(widget),
      name: 'Live widget',
      visible: true,
      locked: false,
    });
  }

  return {
    version: DESIGN_DATA_VERSION,
    width,
    height,
    backgroundColor: bg,
    canvasJSON: {
      version: '6.0.0',
      // Mirror the page colour INSIDE canvasJSON for parity with the seeded
      // templates. This covers the player's canvasJson.backgroundColor fallback
      // (render.ts) even if the top-level backgroundColor were ever absent. It
      // does NOT change Fabric (loadFromJSON reads `background`, not
      // `backgroundColor`); the design-engine deserialize re-assert is what
      // restores Fabric's canvas.backgroundColor in the editor.
      backgroundColor: bg,
      objects,
    },
    layerConfig: layers,
    animationConfig: {},
    animations: null,
    metadata: {
      lastModified: nowIso,
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}

// ════════════════════════════════════════════════════════════════════════════
// VEWPORT SELF-SHOWCASE BLUEPRINT
// ════════════════════════════════════════════════════════════════════════════
//
// A single, fixed, brand-authored "tour of the product" workspace seeded for
// EVERY new owner regardless of their welcome answers — six polished 1920×1080
// designs (each with a full-bleed image, a legibility overlay, headline/sub
// copy, and several with a LIVE embedded widget), all auto-wrapped into
// compositions and looped on the one Free-tier screen, plus a 2×1 video wall.
//
// The builders are PURE and DETERMINISTIC (no I/O, no Date.now beyond the
// caller-supplied `nowIso`, no random except client-style object ids which the
// renderer treats as opaque) so the catalog stays trivially unit-testable. The
// seeded MEDIA-asset URLs are injected at call time via `SeededMediaMap` because
// they are only known after the storage upload runs in the service.

/** Vewport brand palette for the showcase (dark-first, brand blue accents). */
const BRAND = {
  /** Brand blue — the real Vewport accent (#265fe0). */
  blue: '#265fe0',
  /** Deep navy showcase background. */
  navy: '#0A0E1A',
  /** Pure white headlines. */
  white: '#FFFFFF',
  /** Muted zinc-400 sublines. */
  sub: '#A1A1AA',
} as const;

const SHOWCASE_W = 1920;
const SHOWCASE_H = 1080;

/** The key of one of the four seeded brand IMAGE assets. */
export type ShowcaseMediaKey = 'hero' | 'retail' | 'videowall' | 'welcome';

/** Runtime locator for one seeded media asset (filled after the upload). */
export interface SeededMediaRef {
  readonly id: string;
  readonly url: string;
}

/**
 * Maps each seeded image key (plus the demo `embed`) to its persisted
 * id + URL. Built by the service after `storage.putObject` + the media-row
 * insert, then handed to the canvas builders so an image background can carry
 * the real runtime URL + `data.mediaId`.
 *
 * PARTIAL on purpose: object storage has no transactional rollback, so an image
 * whose upload failed is simply absent from the map. `buildShowcaseCanvas`
 * degrades a missing image background to a flat brand fill rather than crashing.
 */
export type SeededMediaMap = Readonly<
  Partial<Record<ShowcaseMediaKey | 'embed', SeededMediaRef>>
>;

/** One showcase design: its copy, its background image, and its widget (if any). */
export interface ShowcaseDesignSpec {
  readonly name: string;
  readonly headline: string;
  readonly sub: string;
  /** Background: a seeded image dimmed behind the copy, or a flat brand fill. */
  readonly background:
    | { readonly kind: 'image'; readonly media: ShowcaseMediaKey }
    | { readonly kind: 'fill'; readonly color: string };
  /** An optional live widget embedded into the canvas. */
  readonly widget?: ShowcaseWidgetSpec;
  /** A small wordmark in a corner (only the hero opener uses it). */
  readonly wordmark?: boolean;
}

/** A live widget to embed into a showcase design. */
export type ShowcaseWidgetSpec =
  | { readonly kind: 'clock' }
  | { readonly kind: 'countdown'; readonly label: string }
  | { readonly kind: 'qr'; readonly text: string }
  | { readonly kind: 'table'; readonly csv: string };

/**
 * The six showcase designs, in playlist order. Copy + palette are fixed brand
 * content; the background `media` keys resolve to the four seeded brand images.
 * Keep this aligned with `docs/USER-GUIDE/use-cases.md` (CLAUDE.md Rule 11).
 */
export const SHOWCASE_DESIGNS: readonly ShowcaseDesignSpec[] = [
  {
    name: 'Welcome to Vewport',
    headline: 'Welcome to Vewport',
    sub: 'Your screens, beautifully managed.',
    background: { kind: 'image', media: 'hero' },
    wordmark: true,
  },
  {
    name: 'One platform, every screen',
    headline: 'One platform. Every screen.',
    sub: 'Everything you need to run beautiful signage.',
    background: { kind: 'image', media: 'retail' },
    widget: {
      kind: 'table',
      csv:
        'Feature,Included\n' +
        'Unlimited designs,Yes\n' +
        'Playlists & scheduling,Yes\n' +
        'Video walls,Yes\n' +
        'Live widgets,Yes\n' +
        'Analytics,Yes',
    },
  },
  {
    name: 'Schedule with precision',
    headline: 'Schedule content to the minute',
    sub: 'Dayparting, time windows and timezones, built in.',
    background: { kind: 'image', media: 'welcome' },
    widget: { kind: 'clock' },
  },
  {
    name: 'Plan your next launch',
    headline: 'Count down to your next launch',
    sub: 'Build anticipation on every display.',
    background: { kind: 'fill', color: BRAND.navy },
    widget: { kind: 'countdown', label: 'Next campaign in' },
  },
  {
    name: 'Built for video walls',
    headline: 'Many screens, one canvas',
    sub: 'Design once. Span any video wall.',
    background: { kind: 'image', media: 'videowall' },
  },
  {
    name: 'Get started',
    headline: 'Make your screens shine',
    sub: 'Scan to explore Vewport — vewport.com',
    background: { kind: 'fill', color: BRAND.blue },
    widget: { kind: 'qr', text: 'https://vewport.com' },
  },
];

/** Stable client-style object id (32 hex chars, no dashes) for a canvas object. */
function objectId(): string {
  return randomUUID().replace(/-/g, '');
}

/**
 * How many days ahead the countdown widget targets — a fixed ~3-week horizon so
 * the seeded "next launch" reads as upcoming. Deterministic given `nowIso`.
 */
const COUNTDOWN_DAYS_AHEAD = 21;

/**
 * Resolve a showcase widget spec into the renderer's element `data.config`
 * shape (the same default-config objects the editor seeds), overriding only the
 * brand-specific fields. Pure.
 */
function widgetConfigFor(
  widget: SampleWidgetSpec,
  nowIso: string,
): Record<string, unknown> {
  switch (widget.kind) {
    case 'clock':
      return { ...CLOCK_DEFAULT_CONFIG };
    case 'countdown': {
      const base = new Date(nowIso).getTime();
      const target = new Date(
        base + COUNTDOWN_DAYS_AHEAD * 24 * 60 * 60 * 1000,
      ).toISOString();
      return {
        ...COUNTDOWN_DEFAULT_CONFIG,
        targetDate: target,
        label: widget.label,
        showSeconds: false,
      };
    }
    case 'qr':
      return { ...QR_DEFAULT_CONFIG, text: widget.text };
    case 'table':
      return {
        ...TABLE_DEFAULT_CONFIG,
        csv: widget.csv,
        headerBackground: BRAND.blue,
        textColor: '#E4E4E7',
      };
    case 'weather':
      return { ...WEATHER_DEFAULT_CONFIG, locationLabel: widget.locationLabel };
    case 'calendar':
      return {
        ...CALENDAR_DEFAULT_CONFIG,
        ...(widget.icalUrl !== undefined ? { icalUrl: widget.icalUrl } : {}),
      };
    default: {
      const _exhaustive: never = widget;
      return _exhaustive;
    }
  }
}

/** The ElementType enum member for a seeded widget. */
function widgetElementType(widget: SampleWidgetSpec): ElementType {
  switch (widget.kind) {
    case 'clock':
      return ElementType.WIDGET_CLOCK;
    case 'countdown':
      return ElementType.WIDGET_COUNTDOWN;
    case 'qr':
      return ElementType.WIDGET_QR;
    case 'table':
      return ElementType.WIDGET_TABLE;
    case 'weather':
      return ElementType.WIDGET_WEATHER;
    case 'calendar':
      return ElementType.WIDGET_CALENDAR;
    default: {
      const _exhaustive: never = widget;
      return _exhaustive;
    }
  }
}

/** The fabric `data.elementType` string for a seeded widget. */
function widgetDataElementType(widget: SampleWidgetSpec): string {
  return widgetElementType(widget);
}

/** Geometry (in design px) for an embedded widget, by kind. */
function widgetGeometry(widget: SampleWidgetSpec): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  switch (widget.kind) {
    case 'clock':
    case 'weather':
      // Top-right, compact.
      return { left: 1380, top: 80, width: 460, height: 180 };
    case 'countdown':
      // Centred lower band, wide.
      return { left: 360, top: 520, width: 1200, height: 220 };
    case 'qr':
      // Bottom area, square.
      return { left: 1500, top: 640, width: 320, height: 320 };
    case 'table':
    case 'calendar':
      // Right half, tall — a list/board.
      return { left: 980, top: 240, width: 820, height: 620 };
    default: {
      const _exhaustive: never = widget;
      return _exhaustive;
    }
  }
}

/**
 * Build a complete, renderable showcase DesignData for one spec: an optional
 * full-bleed background IMAGE (carrying its seeded `data.mediaId` + runtime
 * `src`), a dark gradient/overlay rect for legibility, headline + sub textboxes,
 * an accent band, an optional corner wordmark, and an optional embedded LIVE
 * widget. Each object carries a unique `data.id` with a matching `layerConfig`
 * entry. Pure + deterministic given `media` + `nowIso`.
 */
export function buildShowcaseCanvas(
  spec: ShowcaseDesignSpec,
  media: SeededMediaMap,
  nowIso: string,
): DesignData {
  const width = SHOWCASE_W;
  const height = SHOWCASE_H;
  const objects: Record<string, unknown>[] = [];
  const layers: LayerNode[] = [];

  const bgColor =
    spec.background.kind === 'fill' ? spec.background.color : BRAND.navy;

  // 1) Full-bleed background image (when the spec uses one AND its upload
  // succeeded — a failed upload is simply absent from `media`, in which case
  // the design degrades to the flat navy `bgColor` below).
  const imageRef =
    spec.background.kind === 'image' ? media[spec.background.media] : undefined;
  const hasImage = imageRef !== undefined;
  if (imageRef) {
    const imageId = objectId();
    objects.push({
      type: 'image',
      left: 0,
      top: 0,
      width,
      height,
      // The seeded brand images are 1600×900 (16:9); scale to fill 1920×1080.
      scaleX: width / 1600,
      scaleY: height / 900,
      angle: 0,
      opacity: 1,
      originX: 'left',
      originY: 'top',
      src: imageRef.url,
      crossOrigin: 'anonymous',
      data: {
        id: imageId,
        layerName: 'Background image',
        elementType: 'image',
        layerVisible: true,
        layerLocked: false,
        mediaId: imageRef.id,
      },
    });
    layers.push({
      id: imageId,
      type: ElementType.IMAGE,
      name: 'Background image',
      visible: true,
      locked: false,
    });
  }

  // 2) Dark legibility overlay — only over real imagery (flat-fill designs
  // already have enough contrast).
  const overlayId = objectId();
  const overlayOpacity = hasImage ? 0.55 : 0.0;
  if (overlayOpacity > 0) {
    objects.push({
      type: 'rect',
      left: 0,
      top: 0,
      width,
      height,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      fill: '#05070D',
      opacity: overlayOpacity,
      originX: 'left',
      originY: 'top',
      data: {
        id: overlayId,
        layerName: 'Legibility overlay',
        elementType: 'rect',
        layerVisible: true,
        layerLocked: false,
      },
    });
    layers.push({
      id: overlayId,
      type: ElementType.SHAPE,
      name: 'Legibility overlay',
      visible: true,
      locked: false,
    });
  }

  // 3) Accent band (brand blue) anchoring the headline.
  const bandId = objectId();
  objects.push({
    type: 'rect',
    left: 110,
    top: 250,
    width: 96,
    height: 12,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: BRAND.blue,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    data: {
      id: bandId,
      layerName: 'Accent band',
      elementType: 'rect',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({
    id: bandId,
    type: ElementType.SHAPE,
    name: 'Accent band',
    visible: true,
    locked: false,
  });

  // 4) Headline.
  const headlineId = objectId();
  objects.push({
    type: 'textbox',
    left: 110,
    top: 300,
    width: 1100,
    height: 220,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: BRAND.white,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text: spec.headline,
    fontFamily: 'Space Grotesk, Inter, system-ui, sans-serif',
    fontSize: 104,
    fontWeight: '700',
    textAlign: 'left',
    lineHeight: 1.05,
    data: {
      id: headlineId,
      layerName: 'Headline',
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({
    id: headlineId,
    type: ElementType.TEXT,
    name: 'Headline',
    visible: true,
    locked: false,
  });

  // 5) Subline.
  const subId = objectId();
  objects.push({
    type: 'textbox',
    left: 112,
    top: 540,
    width: 980,
    height: 100,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: BRAND.sub,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    text: spec.sub,
    fontFamily: 'Inter, system-ui, sans-serif',
    fontSize: 40,
    fontWeight: '500',
    textAlign: 'left',
    lineHeight: 1.25,
    data: {
      id: subId,
      layerName: 'Subline',
      elementType: 'text',
      layerVisible: true,
      layerLocked: false,
    },
  });
  layers.push({
    id: subId,
    type: ElementType.TEXT,
    name: 'Subline',
    visible: true,
    locked: false,
  });

  // 6) Optional corner wordmark.
  if (spec.wordmark) {
    const wordmarkId = objectId();
    objects.push({
      type: 'textbox',
      left: 110,
      top: 110,
      width: 360,
      height: 60,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      fill: BRAND.white,
      opacity: 0.85,
      originX: 'left',
      originY: 'top',
      text: 'VEWPORT',
      fontFamily: 'Space Grotesk, Inter, system-ui, sans-serif',
      fontSize: 34,
      fontWeight: '700',
      textAlign: 'left',
      lineHeight: 1,
      charSpacing: 320,
      data: {
        id: wordmarkId,
        layerName: 'Wordmark',
        elementType: 'text',
        layerVisible: true,
        layerLocked: false,
      },
    });
    layers.push({
      id: wordmarkId,
      type: ElementType.TEXT,
      name: 'Wordmark',
      visible: true,
      locked: false,
    });
  }

  // 7) Optional embedded LIVE widget.
  if (spec.widget) {
    const widgetId = objectId();
    const geom = widgetGeometry(spec.widget);
    objects.push({
      type: 'rect',
      left: geom.left,
      top: geom.top,
      width: geom.width,
      height: geom.height,
      scaleX: 1,
      scaleY: 1,
      angle: 0,
      fill: 'rgba(10,14,26,0.65)',
      opacity: 1,
      originX: 'left',
      originY: 'top',
      data: {
        id: widgetId,
        layerName: 'Live widget',
        elementType: widgetDataElementType(spec.widget),
        layerVisible: true,
        layerLocked: false,
        config: widgetConfigFor(spec.widget, nowIso),
      },
    });
    layers.push({
      id: widgetId,
      type: widgetElementType(spec.widget),
      name: 'Live widget',
      visible: true,
      locked: false,
    });
  }

  return {
    version: DESIGN_DATA_VERSION,
    width,
    height,
    backgroundColor: bgColor,
    canvasJSON: {
      version: '6.0.0',
      // Mirror the page colour INSIDE canvasJSON for parity with the seeded
      // templates. This covers the player's canvasJson.backgroundColor fallback
      // (render.ts) even if the top-level backgroundColor were ever absent. It
      // does NOT change Fabric (loadFromJSON reads `background`, not
      // `backgroundColor`); the design-engine deserialize re-assert is what
      // restores Fabric's canvas.backgroundColor in the editor.
      backgroundColor: bgColor,
      objects,
    },
    layerConfig: layers,
    animationConfig: {},
    animations: null,
    metadata: {
      lastModified: nowIso,
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}

// ════════════════════════════════════════════════════════════════════════════
// UNIVERSAL ALL-WIDGETS SHOWCASE
// ════════════════════════════════════════════════════════════════════════════
//
// A single "every widget, one per slide" playlist an owner can seed on demand
// (POST /v1/onboarding/widget-showcase) to preview the WHOLE widget catalog.
// UNLIKE the six-slide brand SHOWCASE above (fixed, hand-picked widgets), this
// iterates {@link WIDGET_KINDS} so it SELF-EXTENDS the moment a 16th widget is
// added to WIDGET_DESCRIPTORS — there is no per-kind switch to keep in sync.
// Each slide is one 1920×1080 design placing a SINGLE widget host rect (sized
// to the descriptor's natural box) CENTERED on a brand-navy canvas, with
// `data.config` seeded from the descriptor's defaultConfig (the two live-data
// defaults that would render an error offline are repaired — see below).

/** Fixed name of the seeded all-widgets showcase playlist — its idempotency anchor. */
export const WIDGET_SHOWCASE_PLAYLIST_NAME = 'All widgets showcase';

/** Tag stamped on every showcase design so it reads as showcase content in lists. */
export const WIDGET_SHOWCASE_TAG = 'widget-showcase';

/** The real marketing URL the showcase QR encodes (the default is the unreachable vewport.local). */
export const WIDGET_SHOWCASE_QR_URL = 'https://vewport.com';

/** Seconds each showcase slide holds before advancing. */
export const WIDGET_SHOWCASE_ITEM_SECONDS = 10;

/**
 * How far ahead the showcase countdown targets, re-derived from the seed-time
 * `nowIso`. COUNTDOWN_DEFAULT_CONFIG.targetDate is frozen at MODULE LOAD (24h
 * out), so by seed time it can already be in the past and render "Time's up!";
 * deriving from `nowIso` keeps the tile a live, forward-counting demo.
 */
const WIDGET_SHOWCASE_COUNTDOWN_DAYS_AHEAD = 14;

/**
 * Resolve a widget kind's design-time config for the showcase — the descriptor
 * `defaultConfig`, with the two live-data defaults that would render an ERROR
 * offline repaired:
 *   - countdown.targetDate — re-derived from `nowIso` (see above).
 *   - qr.text — the real https://vewport.com (the default is the unreachable
 *     vewport.local placeholder).
 * calendar / rss keep their default feed URLs: with no network they degrade to a
 * graceful empty/placeholder state (a "no upcoming events" / loading card), not
 * a hard error — an accepted, degraded-but-not-broken preview tile. Pure.
 */
export function widgetShowcaseConfig(
  kind: WidgetKind,
  defaultConfig: WidgetConfig,
  nowIso: string,
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    ...(defaultConfig as unknown as Record<string, unknown>),
  };
  if (kind === ElementType.WIDGET_COUNTDOWN) {
    const base = new Date(nowIso).getTime();
    config.targetDate = new Date(
      base + WIDGET_SHOWCASE_COUNTDOWN_DAYS_AHEAD * 24 * 60 * 60 * 1000,
    ).toISOString();
  } else if (kind === ElementType.WIDGET_QR) {
    config.text = WIDGET_SHOWCASE_QR_URL;
  }
  return config;
}

/**
 * Build a renderable 1920×1080 DesignData for ONE widget kind: a brand-navy
 * canvas with a SINGLE widget host rect placed at the descriptor's natural box
 * size (clamped to the canvas), CENTERED, carrying `data.elementType = kind` and
 * `data.config` from {@link widgetShowcaseConfig}, plus a 1:1 `layerConfig`
 * entry. `angle: 0` (the seed-data rotation-origin convention). Pure +
 * deterministic given `nowIso`.
 */
export function buildWidgetShowcaseCanvas(
  kind: WidgetKind,
  nowIso: string,
): DesignData {
  const width = SHOWCASE_W;
  const height = SHOWCASE_H;
  const descriptor = WIDGET_DESCRIPTORS[kind];
  const objects: Record<string, unknown>[] = [];
  const layers: LayerNode[] = [];

  const boxW = Math.min(descriptor.width, width);
  const boxH = Math.min(descriptor.height, height);
  const left = Math.round((width - boxW) / 2);
  const top = Math.round((height - boxH) / 2);
  const id = objectId();

  objects.push({
    type: 'rect',
    left,
    top,
    width: boxW,
    height: boxH,
    scaleX: 1,
    scaleY: 1,
    angle: 0,
    fill: descriptor.fill,
    opacity: 1,
    originX: 'left',
    originY: 'top',
    data: {
      id,
      layerName: descriptor.name,
      elementType: kind,
      layerVisible: true,
      layerLocked: false,
      config: widgetShowcaseConfig(kind, descriptor.defaultConfig, nowIso),
    },
  });
  layers.push({
    id,
    type: kind,
    name: descriptor.name,
    visible: true,
    locked: false,
  });

  return {
    version: DESIGN_DATA_VERSION,
    width,
    height,
    backgroundColor: BRAND.navy,
    canvasJSON: {
      version: '6.0.0',
      backgroundColor: BRAND.navy,
      objects,
    },
    layerConfig: layers,
    animationConfig: {},
    animations: null,
    metadata: {
      lastModified: nowIso,
      engineVersion: DESIGN_ENGINE_VERSION,
    },
  };
}
