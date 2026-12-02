import 'reflect-metadata';
import {
  ElementType,
  OnboardingGoal,
  OnboardingUseCase,
  OrgPlan,
  WIDGET_DESCRIPTORS,
  WIDGET_KINDS,
} from '@vewport/shared-types';
import {
  accentForUseCase,
  backgroundForUseCase,
  buildSampleCanvas,
  buildShowcaseCanvas,
  buildWidgetShowcaseCanvas,
  resolveSampleBlueprint,
  SHOWCASE_DESIGNS,
  WIDGET_SHOWCASE_QR_URL,
  widgetShowcaseConfig,
  type SeededMediaMap,
} from '../sample-content.catalog';

/** A fully-populated seeded-media map (every brand image uploaded OK). */
const FULL_MEDIA: SeededMediaMap = {
  hero: { id: 'mid-hero', url: 'https://cdn/hero.webp' },
  retail: { id: 'mid-retail', url: 'https://cdn/retail.webp' },
  videowall: { id: 'mid-videowall', url: 'https://cdn/videowall.webp' },
  welcome: { id: 'mid-welcome', url: 'https://cdn/welcome.webp' },
  embed: { id: 'mid-embed', url: 'https://www.youtube.com/embed/dQw4w9WgXcQ' },
};

describe('sample-content catalog', () => {
  describe('resolveSampleBlueprint — plan caps the seed volume', () => {
    it('FREE → 2 designs + 1 screen', () => {
      const bp = resolveSampleBlueprint(
        OnboardingUseCase.RETAIL,
        [OnboardingGoal.PROMOTIONS],
        OrgPlan.FREE,
      );
      expect(bp.designs).toHaveLength(2);
      expect(bp.screenNames).toHaveLength(1);
    });

    it('STARTER → 3 designs + 2 screens', () => {
      const bp = resolveSampleBlueprint(
        OnboardingUseCase.HOSPITALITY,
        [OnboardingGoal.MENUS],
        OrgPlan.STARTER,
      );
      expect(bp.designs).toHaveLength(3);
      expect(bp.screenNames).toHaveLength(2);
    });

    it('PROFESSIONAL → 4 designs + 3 screens', () => {
      const bp = resolveSampleBlueprint(
        OnboardingUseCase.OFFICE,
        [OnboardingGoal.INTERNAL_COMMS],
        OrgPlan.PROFESSIONAL,
      );
      expect(bp.designs).toHaveLength(4);
      expect(bp.screenNames).toHaveLength(3);
    });
  });

  it('leads with a goal-specific design', () => {
    const promo = resolveSampleBlueprint(
      OnboardingUseCase.RETAIL,
      [OnboardingGoal.PROMOTIONS],
      OrgPlan.PROFESSIONAL,
    );
    expect(promo.designs[0].headline).toBe('Now 20% off');

    const menus = resolveSampleBlueprint(
      OnboardingUseCase.HOSPITALITY,
      [OnboardingGoal.MENUS],
      OrgPlan.PROFESSIONAL,
    );
    expect(menus.designs[0].headline).toBe("Today's menu");
  });

  it('multi-goal: seeds one lead per picked goal, in pick order, above the plan cap', () => {
    const bp = resolveSampleBlueprint(
      OnboardingUseCase.HOSPITALITY,
      [OnboardingGoal.MENUS, OnboardingGoal.PROMOTIONS, OnboardingGoal.ANNOUNCEMENTS],
      OrgPlan.FREE, // sizing caps designs at 2, but all 3 leads must survive
    );
    expect(bp.designs).toHaveLength(3);
    expect(bp.designs.map((d) => d.name)).toEqual([
      'Menu board',
      'Promotion',
      'Announcement',
    ]);
    // Duplicate goals collapse — the seed never repeats a lead.
    const deduped = resolveSampleBlueprint(
      OnboardingUseCase.RETAIL,
      [OnboardingGoal.PROMOTIONS, OnboardingGoal.PROMOTIONS],
      OrgPlan.FREE,
    );
    expect(
      deduped.designs.filter((d) => d.name === 'Promotion'),
    ).toHaveLength(1);
  });

  it('names the playlist after the use-case', () => {
    const bp = resolveSampleBlueprint(
      OnboardingUseCase.EVENTS,
      [OnboardingGoal.WAYFINDING],
      OrgPlan.STARTER,
    );
    expect(bp.playlistName).toContain('Events');
    expect(bp.screenNames[0]).toBe('Entrance Display');
  });

  it('every use-case resolves a hex palette', () => {
    for (const useCase of Object.values(OnboardingUseCase)) {
      expect(accentForUseCase(useCase)).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(backgroundForUseCase(useCase)).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it('carries the per-vertical identity fields (accent / bg / video-wall name)', () => {
    const bp = resolveSampleBlueprint(
      OnboardingUseCase.HOSPITALITY,
      [OnboardingGoal.MENUS],
      OrgPlan.PROFESSIONAL,
    );
    expect(bp.accent).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(bp.background).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(bp.videoWallName).toContain('Lobby');
    expect(Array.isArray(bp.schedules)).toBe(true);
  });

  it('embeds at least one live widget in a tailored seed (it is not flat text)', () => {
    const bp = resolveSampleBlueprint(
      OnboardingUseCase.HOSPITALITY,
      [OnboardingGoal.MENUS],
      OrgPlan.PROFESSIONAL,
    );
    expect(bp.designs.some((d) => d.widget !== undefined)).toBe(true);
  });

  it('healthcare now-serving board is ticket-only — never a patient name column', () => {
    const bp = resolveSampleBlueprint(
      OnboardingUseCase.HEALTHCARE,
      [OnboardingGoal.ANNOUNCEMENTS],
      OrgPlan.PROFESSIONAL,
    );
    const nowServing = bp.designs.find((d) => d.name === 'Now serving');
    expect(nowServing).toBeDefined();
    expect(nowServing?.widget?.kind).toBe('table');
    const csv =
      nowServing?.widget?.kind === 'table' ? nowServing.widget.csv : '';
    // Compliance default: the seeded board calls by ticket + destination only.
    // It must not ship a name column / sample patient names.
    expect(csv.toLowerCase()).not.toContain('name');
    expect(csv).toContain('A23');
  });

  it('seeds a real open-hours + after-hours schedule for business-hours verticals', () => {
    const bp = resolveSampleBlueprint(
      OnboardingUseCase.HEALTHCARE,
      [OnboardingGoal.ANNOUNCEMENTS],
      OrgPlan.FREE,
    );
    expect(bp.schedules.length).toBe(2);
    expect(bp.schedules.map((s) => s.content).sort()).toEqual([
      'playlist',
      'sleep',
    ]);
  });

  describe('buildSampleCanvas', () => {
    it('produces a renderable DesignData with accent wash + band + headline + subline', () => {
      const canvas = buildSampleCanvas(
        1920,
        1080,
        '#0B0B10',
        'Hello',
        'World',
        '#F43F5E',
        '2026-06-04T00:00:00.000Z',
      );
      expect(canvas.width).toBe(1920);
      expect(canvas.height).toBe(1080);
      expect(canvas.backgroundColor).toBe('#0B0B10');
      // canvasJSON.objects is loosely typed (unknown) on DesignData — cast to a
      // record array to assert on the fabric objects we wrote.
      const objects = canvas.canvasJSON.objects as Array<Record<string, unknown>>;
      // wash + accent band + headline + subline (no widget).
      expect(objects).toHaveLength(4);
      expect(canvas.layerConfig).toHaveLength(4);
      const texts = objects
        .map((o) => o.text)
        .filter((t): t is string => typeof t === 'string');
      expect(texts).toEqual(['Hello', 'World']);
    });

    it('embeds a live widget object (with data.config) when the design carries one', () => {
      const canvas = buildSampleCanvas(
        1920,
        1080,
        '#06100C',
        'Now serving',
        'Ticket only',
        '#10B981',
        '2026-06-04T00:00:00.000Z',
        { kind: 'table', csv: 'Now serving,Please go to\nA23,Room 4' },
      );
      const objects = canvas.canvasJSON.objects as Array<Record<string, unknown>>;
      // wash + band + headline + sub + the widget host rect.
      expect(objects).toHaveLength(5);
      const widget = objects.find(
        (o) =>
          (o.data as Record<string, unknown> | undefined)?.elementType ===
          'widget_table',
      );
      expect(widget).toBeDefined();
      const config = (widget?.data as Record<string, unknown>).config as
        | Record<string, unknown>
        | undefined;
      expect(config?.csv).toContain('A23,Room 4');
    });
  });

  describe('Vewport showcase blueprint', () => {
    it('defines six showcase designs in a fixed order', () => {
      expect(SHOWCASE_DESIGNS).toHaveLength(6);
      expect(SHOWCASE_DESIGNS.map((d) => d.name)).toEqual([
        'Welcome to Vewport',
        'One platform, every screen',
        'Schedule with precision',
        'Plan your next launch',
        'Built for video walls',
        'Get started',
      ]);
    });

    it('embeds live clock / countdown / qr / table widgets across the set', () => {
      const widgetKinds = SHOWCASE_DESIGNS.map((d) => d.widget?.kind).filter(
        (k): k is NonNullable<typeof k> => k != null,
      );
      expect(new Set(widgetKinds)).toEqual(
        new Set(['table', 'clock', 'countdown', 'qr']),
      );
    });

    it('buildShowcaseCanvas emits an image background carrying its seeded mediaId + url', () => {
      const hero = SHOWCASE_DESIGNS[0]; // image bg, no widget, wordmark
      const canvas = buildShowcaseCanvas(
        hero,
        FULL_MEDIA,
        '2026-06-06T00:00:00.000Z',
      );
      expect(canvas.width).toBe(1920);
      expect(canvas.height).toBe(1080);
      const objects = canvas.canvasJSON.objects as Array<Record<string, unknown>>;
      const image = objects.find((o) => o.type === 'image');
      expect(image).toBeDefined();
      expect(image?.src).toBe('https://cdn/hero.webp');
      expect((image?.data as Record<string, unknown>).mediaId).toBe('mid-hero');
      // Every object has a unique data.id, and layerConfig mirrors it 1:1.
      const ids = objects.map(
        (o) => (o.data as Record<string, unknown>).id as string,
      );
      expect(new Set(ids).size).toBe(ids.length);
      expect(canvas.layerConfig).toHaveLength(objects.length);
    });

    it('embeds a widget object whose data.config matches the renderer contract', () => {
      const countdown = SHOWCASE_DESIGNS[3]; // fill bg + countdown widget
      const canvas = buildShowcaseCanvas(
        countdown,
        FULL_MEDIA,
        '2026-06-06T00:00:00.000Z',
      );
      const objects = canvas.canvasJSON.objects as Array<Record<string, unknown>>;
      const widget = objects.find(
        (o) =>
          (o.data as Record<string, unknown>).elementType ===
          'widget_countdown',
      );
      expect(widget).toBeDefined();
      const config = (widget?.data as Record<string, unknown>)
        .config as Record<string, unknown>;
      expect(config.label).toBe('Next campaign in');
      // The target date is ~3 weeks ahead of the supplied nowIso (deterministic).
      const target = new Date(config.targetDate as string).getTime();
      const base = new Date('2026-06-06T00:00:00.000Z').getTime();
      expect(target - base).toBe(21 * 24 * 60 * 60 * 1000);
    });

    it('degrades a missing image background to a flat fill (no crash, no image object)', () => {
      const builtFromWelcome = SHOWCASE_DESIGNS[2]; // image bg: welcome
      // Simulate an upload failure: the `welcome` key is absent from the map.
      const partial = { ...FULL_MEDIA } as Record<string, unknown>;
      delete partial.welcome;
      const canvas = buildShowcaseCanvas(
        builtFromWelcome,
        partial as SeededMediaMap,
        '2026-06-06T00:00:00.000Z',
      );
      const objects = canvas.canvasJSON.objects as Array<Record<string, unknown>>;
      expect(objects.some((o) => o.type === 'image')).toBe(false);
      // Headline + sub still render.
      const texts = objects
        .map((o) => o.text)
        .filter((t): t is string => typeof t === 'string');
      expect(texts).toContain('Schedule content to the minute');
    });
  });

  describe('universal all-widgets showcase — buildWidgetShowcaseCanvas', () => {
    const NOW = '2026-07-23T12:00:00.000Z';

    it('there are 15 widget kinds (guards the "one design per widget" claim)', () => {
      expect(WIDGET_KINDS).toHaveLength(15);
    });

    it('builds ONE centered widget rect per kind (exhaustive — a missing kind fails)', () => {
      for (const kind of WIDGET_KINDS) {
        const descriptor = WIDGET_DESCRIPTORS[kind];
        const canvas = buildWidgetShowcaseCanvas(kind, NOW);

        expect(canvas.width).toBe(1920);
        expect(canvas.height).toBe(1080);

        const objects = canvas.canvasJSON.objects as Array<
          Record<string, unknown>
        >;
        // Exactly one object: the single widget host rect.
        expect(objects).toHaveLength(1);
        expect(canvas.layerConfig).toHaveLength(1);

        const widget = objects[0];
        expect(widget.type).toBe('rect');
        expect(widget.angle).toBe(0);
        const data = widget.data as Record<string, unknown>;
        // data.elementType is the widget kind (e.g. widget_clock).
        expect(data.elementType).toBe(kind);
        expect(data.layerName).toBe(descriptor.name);
        // A config object is always present.
        expect(typeof data.config).toBe('object');
        expect(data.config).not.toBeNull();

        // Sized to the descriptor box and centered on the 1920×1080 canvas.
        const boxW = Math.min(descriptor.width, 1920);
        const boxH = Math.min(descriptor.height, 1080);
        expect(widget.width).toBe(boxW);
        expect(widget.height).toBe(boxH);
        expect(widget.left).toBe(Math.round((1920 - boxW) / 2));
        expect(widget.top).toBe(Math.round((1080 - boxH) / 2));

        // The layer type mirrors the widget kind 1:1.
        expect(canvas.layerConfig[0].type).toBe(kind);
      }
    });

    it('re-derives the countdown target to a FUTURE date (not the module-load constant)', () => {
      const canvas = buildWidgetShowcaseCanvas(
        ElementType.WIDGET_COUNTDOWN,
        NOW,
      );
      const objects = canvas.canvasJSON.objects as Array<
        Record<string, unknown>
      >;
      const config = (objects[0].data as Record<string, unknown>)
        .config as Record<string, unknown>;
      const target = new Date(config.targetDate as string).getTime();
      expect(target).toBeGreaterThan(new Date(NOW).getTime());
    });

    it('encodes the real marketing URL in the QR widget (never vewport.local)', () => {
      const canvas = buildWidgetShowcaseCanvas(ElementType.WIDGET_QR, NOW);
      const objects = canvas.canvasJSON.objects as Array<
        Record<string, unknown>
      >;
      const config = (objects[0].data as Record<string, unknown>)
        .config as Record<string, unknown>;
      expect(config.text).toBe('https://vewport.com');
      expect(config.text).toBe(WIDGET_SHOWCASE_QR_URL);
      expect(String(config.text)).not.toContain('vewport.local');
    });

    it('widgetShowcaseConfig leaves non-live-data widgets untouched', () => {
      const clockCfg = widgetShowcaseConfig(
        ElementType.WIDGET_CLOCK,
        WIDGET_DESCRIPTORS[ElementType.WIDGET_CLOCK].defaultConfig,
        NOW,
      );
      // Clock has no live-data default to repair — passthrough of the default.
      expect(clockCfg).toEqual({
        ...WIDGET_DESCRIPTORS[ElementType.WIDGET_CLOCK].defaultConfig,
      });
    });
  });
});
