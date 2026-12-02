import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CALENDAR_DEFAULT_CONFIG,
  ElementType,
  SOCIAL_DEFAULT_CONFIG,
  TABLE_DEFAULT_CONFIG,
  type CalendarWidgetConfig,
  type SocialWidgetConfig,
  type TableWidgetConfig,
} from '@vewport/shared-types';

import { DesignEngine } from '../src/DesignEngine';
import { readElementData } from '../src/elements/BaseElement';
import { createElementFromConfig } from '../src/elements/registry';
import { createWidgetElement } from '../src/elements/WidgetElement';
import {
  createCalendarWidgetElement,
  createSocialWidgetElement,
  createTableWidgetElement,
} from '../src/elements/widgets';
import { createCanvasElement } from './helpers/canvas';

interface Harness {
  engine: DesignEngine;
  element: HTMLCanvasElement;
}

function setup(): Harness {
  const element = createCanvasElement(1920, 1080);
  const engine = new DesignEngine(element, {
    width: 1920,
    height: 1080,
    historyDebounceMs: 10,
  });
  return { engine, element };
}

const SHIPPING_WIDGET_TYPES = [
  ElementType.WIDGET_CLOCK,
  ElementType.WIDGET_WEATHER,
  ElementType.WIDGET_RSS,
  ElementType.WIDGET_QR,
  ElementType.WIDGET_HTML,
  ElementType.WIDGET_COUNTDOWN,
  ElementType.WIDGET_SOCIAL,
  ElementType.WIDGET_CALENDAR,
] as const;

describe('WidgetElement — factory', () => {
  it.each(SHIPPING_WIDGET_TYPES)(
    'createWidgetElement produces a Rect with widget data for %s',
    (widgetType) => {
      const { object, id } = createWidgetElement(widgetType);
      expect(typeof id).toBe('string');
      expect(id.length).toBeGreaterThan(0);
      expect(object.type).toBe('rect');
      const data = readElementData(object);
      expect(data?.id).toBe(id);
      expect(data?.elementType).toBe(widgetType);
      const rawData = (object as { data?: Record<string, unknown> }).data;
      expect(rawData?.config).toBeDefined();
      expect(typeof rawData?.config).toBe('object');
    },
  );

  it('createWidgetElement merges overrides onto default config', () => {
    const { object } = createWidgetElement(ElementType.WIDGET_CLOCK, {
      config: { timeFormat: '12h', showSeconds: true },
    });
    const rawData = (object as { data?: Record<string, unknown> }).data;
    const config = rawData?.config as Record<string, unknown>;
    expect(config.timeFormat).toBe('12h');
    expect(config.showSeconds).toBe(true);
    // Fields not overridden must fall back to defaults.
    expect(config.showDate).toBe(true);
    expect(config.timezone).toBe('local');
  });

  it('createWidgetElement respects explicit id override', () => {
    const { id } = createWidgetElement(ElementType.WIDGET_CLOCK, {
      id: 'w-forced-id',
    });
    expect(id).toBe('w-forced-id');
  });
});

describe('registry — widget factories', () => {
  it.each(SHIPPING_WIDGET_TYPES)(
    'createElementFromConfig routes %s to the widget factory',
    (widgetType) => {
      const { object, id } = createElementFromConfig({ type: widgetType });
      const data = readElementData(object);
      expect(data?.elementType).toBe(widgetType);
      expect(id).toBeTruthy();
    },
  );

  it('every ElementType.WIDGET_* has a registered factory', () => {
    // As of Session 6.1 all widget kinds (clock/weather/rss/qr/html/
    // countdown/social/calendar/table) are wired through the registry.
    const widgetTypes: ElementType[] = [
      ElementType.WIDGET_CLOCK,
      ElementType.WIDGET_WEATHER,
      ElementType.WIDGET_RSS,
      ElementType.WIDGET_QR,
      ElementType.WIDGET_HTML,
      ElementType.WIDGET_COUNTDOWN,
      ElementType.WIDGET_SOCIAL,
      ElementType.WIDGET_CALENDAR,
      ElementType.WIDGET_TABLE,
    ];
    for (const type of widgetTypes) {
      expect(() => createElementFromConfig({ type } as { type: ElementType })).not.toThrow();
    }
  });
});

describe('widgets.ts factory wrappers — social + calendar', () => {
  it('creates a WIDGET_SOCIAL element with default config', () => {
    const { object, id, props } = createSocialWidgetElement();
    expect(id).toBeTruthy();
    expect(object.type).toBe('rect');
    const data = readElementData(object);
    expect(data?.elementType).toBe(ElementType.WIDGET_SOCIAL);
    const rawData = (object as { data?: Record<string, unknown> }).data;
    const config = rawData?.config as Record<string, unknown>;
    expect(config.kind).toBe('social');
    expect(config.url).toBe(SOCIAL_DEFAULT_CONFIG.url);
    expect(config.style).toBe('full');
    expect(props.width).toBeGreaterThan(0);
    expect(props.height).toBeGreaterThan(0);
  });

  it('serialize → deserialize round-trips WIDGET_SOCIAL config', () => {
    const element = createCanvasElement(1920, 1080);
    const engine = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    try {
      const id = engine.addElement(ElementType.WIDGET_SOCIAL, {
        config: { kind: 'social', url: 'https://example.com/post', style: 'compact' },
      });
      const snapshot = engine.serialize();
      const json = JSON.stringify(snapshot);
      const rehydrated = JSON.parse(json) as typeof snapshot;
      const found = (rehydrated.canvasJSON.objects as Array<{
        data?: { id?: string; elementType?: string; config?: Record<string, unknown> };
      }>).find((o) => o.data?.id === id);
      expect(found).toBeDefined();
      expect(found?.data?.elementType).toBe(ElementType.WIDGET_SOCIAL);
      expect(found?.data?.config?.kind).toBe('social');
      expect(found?.data?.config?.url).toBe('https://example.com/post');
      expect(found?.data?.config?.style).toBe('compact');
    } finally {
      engine.dispose();
    }
  });

  it('updates SocialWidgetConfig.url via data.config patch', () => {
    const element = createCanvasElement(1920, 1080);
    const engine = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    try {
      const id = engine.addElement(ElementType.WIDGET_SOCIAL);
      const obj = engine.getElement(id) as { data?: { config?: SocialWidgetConfig } } | null;
      const currentConfig = obj?.data?.config ?? SOCIAL_DEFAULT_CONFIG;
      engine.updateElementProperties(id, {
        data: {
          ...(obj?.data ?? {}),
          config: { ...currentConfig, url: 'https://new.example.com' },
        },
      });
      const updated = engine.getElement(id) as {
        data?: { config?: SocialWidgetConfig };
      } | null;
      expect(updated?.data?.config?.url).toBe('https://new.example.com');
      expect(updated?.data?.config?.kind).toBe('social');
    } finally {
      engine.dispose();
    }
  });

  it('creates a WIDGET_CALENDAR element with default config', () => {
    const { object, id } = createCalendarWidgetElement();
    expect(id).toBeTruthy();
    const data = readElementData(object);
    expect(data?.elementType).toBe(ElementType.WIDGET_CALENDAR);
    const rawData = (object as { data?: Record<string, unknown> }).data;
    const config = rawData?.config as Record<string, unknown>;
    expect(config.kind).toBe('calendar');
    expect(config.icalUrl).toBe(CALENDAR_DEFAULT_CONFIG.icalUrl);
    expect(config.upcomingCount).toBe(5);
  });

  it('serialize → deserialize round-trips WIDGET_CALENDAR config', () => {
    const element = createCanvasElement(1920, 1080);
    const engine = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    try {
      const id = engine.addElement(ElementType.WIDGET_CALENDAR, {
        config: {
          kind: 'calendar',
          icalUrl: 'https://example.com/cal.ics',
          upcomingCount: 10,
        },
      });
      const snapshot = engine.serialize();
      const json = JSON.stringify(snapshot);
      const rehydrated = JSON.parse(json) as typeof snapshot;
      const found = (rehydrated.canvasJSON.objects as Array<{
        data?: { id?: string; elementType?: string; config?: Record<string, unknown> };
      }>).find((o) => o.data?.id === id);
      expect(found).toBeDefined();
      expect(found?.data?.elementType).toBe(ElementType.WIDGET_CALENDAR);
      expect(found?.data?.config?.icalUrl).toBe('https://example.com/cal.ics');
      expect(found?.data?.config?.upcomingCount).toBe(10);
    } finally {
      engine.dispose();
    }
  });

  it('updates CalendarWidgetConfig.upcomingCount via data.config patch', () => {
    const element = createCanvasElement(1920, 1080);
    const engine = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    try {
      const id = engine.addElement(ElementType.WIDGET_CALENDAR);
      const obj = engine.getElement(id) as { data?: { config?: CalendarWidgetConfig } } | null;
      const currentConfig = obj?.data?.config ?? CALENDAR_DEFAULT_CONFIG;
      engine.updateElementProperties(id, {
        data: {
          ...(obj?.data ?? {}),
          config: { ...currentConfig, upcomingCount: 12 },
        },
      });
      const updated = engine.getElement(id) as {
        data?: { config?: CalendarWidgetConfig };
      } | null;
      expect(updated?.data?.config?.upcomingCount).toBe(12);
      expect(updated?.data?.config?.kind).toBe('calendar');
    } finally {
      engine.dispose();
    }
  });
});

describe('widgets.ts factory wrapper — table (Session 6.1 Track B)', () => {
  it('creates a WIDGET_TABLE element with default config', () => {
    const { object, id, props } = createTableWidgetElement();
    expect(id).toBeTruthy();
    expect(object.type).toBe('rect');
    const data = readElementData(object);
    expect(data?.elementType).toBe(ElementType.WIDGET_TABLE);
    const rawData = (object as { data?: Record<string, unknown> }).data;
    const config = rawData?.config as Record<string, unknown>;
    expect(config.kind).toBe('table');
    expect(config.csv).toBe(TABLE_DEFAULT_CONFIG.csv);
    expect(config.hasHeader).toBe(true);
    expect(config.alternateRowBackground).toBe(true);
    expect(config.headerBackground).toBe(TABLE_DEFAULT_CONFIG.headerBackground);
    expect(config.textColor).toBe(TABLE_DEFAULT_CONFIG.textColor);
    expect(props.width).toBeGreaterThan(0);
    expect(props.height).toBeGreaterThan(0);
  });

  it('serialize → deserialize round-trips TableWidgetConfig', () => {
    const element = createCanvasElement(1920, 1080);
    const engine = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    try {
      const csv = 'col1,col2\nx,y\nz,w';
      const id = engine.addElement(ElementType.WIDGET_TABLE, {
        config: {
          kind: 'table',
          csv,
          hasHeader: false,
          alternateRowBackground: false,
          headerBackground: '#3f3f46',
          textColor: '#fafafa',
        },
      });
      const snapshot = engine.serialize();
      const json = JSON.stringify(snapshot);
      const rehydrated = JSON.parse(json) as typeof snapshot;
      const found = (rehydrated.canvasJSON.objects as Array<{
        data?: { id?: string; elementType?: string; config?: Record<string, unknown> };
      }>).find((o) => o.data?.id === id);
      expect(found).toBeDefined();
      expect(found?.data?.elementType).toBe(ElementType.WIDGET_TABLE);
      expect(found?.data?.config?.kind).toBe('table');
      expect(found?.data?.config?.csv).toBe(csv);
      expect(found?.data?.config?.hasHeader).toBe(false);
      expect(found?.data?.config?.alternateRowBackground).toBe(false);
      expect(found?.data?.config?.headerBackground).toBe('#3f3f46');
      expect(found?.data?.config?.textColor).toBe('#fafafa');
    } finally {
      engine.dispose();
    }
  });

  it('updates csv property via data.config patch', () => {
    const element = createCanvasElement(1920, 1080);
    const engine = new DesignEngine(element, {
      width: 1920,
      height: 1080,
      historyDebounceMs: 10,
    });
    try {
      const id = engine.addElement(ElementType.WIDGET_TABLE);
      const obj = engine.getElement(id) as { data?: { config?: TableWidgetConfig } } | null;
      const currentConfig = obj?.data?.config ?? TABLE_DEFAULT_CONFIG;
      const nextCsv = 'a,b,c\n1,2,3';
      engine.updateElementProperties(id, {
        data: {
          ...(obj?.data ?? {}),
          config: { ...currentConfig, csv: nextCsv, hasHeader: false },
        },
      });
      const updated = engine.getElement(id) as {
        data?: { config?: TableWidgetConfig };
      } | null;
      expect(updated?.data?.config?.csv).toBe(nextCsv);
      expect(updated?.data?.config?.hasHeader).toBe(false);
      expect(updated?.data?.config?.kind).toBe('table');
      // Other config fields preserved by the spread.
      expect(updated?.data?.config?.alternateRowBackground).toBe(true);
    } finally {
      engine.dispose();
    }
  });
});

describe('DesignEngine — widget integration', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = setup();
  });

  afterEach(() => {
    if (!harness.engine.isDisposed()) {
      harness.engine.dispose();
    }
  });

  it('engine.addElement(WIDGET_CLOCK) adds a Rect with default clock config', () => {
    const id = harness.engine.addElement(ElementType.WIDGET_CLOCK);
    const obj = harness.engine.getElement(id);
    expect(obj).not.toBeNull();
    const data = (obj as { data?: Record<string, unknown> }).data;
    expect(data?.elementType).toBe(ElementType.WIDGET_CLOCK);
    const config = data?.config as Record<string, unknown>;
    expect(config.timeFormat).toBe('24h');
  });

  it('engine.addElement passes config overrides through to data.config', () => {
    const id = harness.engine.addElement(ElementType.WIDGET_COUNTDOWN, {
      config: {
        targetDate: '2030-01-01T00:00:00.000Z',
        expiredMessage: 'Gone!',
        showDays: true,
        showHours: true,
        showMinutes: true,
        showSeconds: false,
      },
    });
    const obj = harness.engine.getElement(id);
    const data = (obj as { data?: Record<string, unknown> }).data;
    const config = data?.config as Record<string, unknown>;
    expect(config.targetDate).toBe('2030-01-01T00:00:00.000Z');
    expect(config.expiredMessage).toBe('Gone!');
    expect(config.showSeconds).toBe(false);
  });

  it('duplicateElement preserves widget config in the clone', () => {
    const id = harness.engine.addElement(ElementType.WIDGET_QR, {
      config: { text: 'https://example.com', foregroundColor: '#ff0000' },
    });
    const cloneId = harness.engine.duplicateElement(id);
    expect(cloneId).not.toBe(id);
    const clone = harness.engine.getElement(cloneId);
    const cloneData = (clone as { data?: Record<string, unknown> }).data;
    const cloneConfig = cloneData?.config as Record<string, unknown>;
    expect(cloneConfig.text).toBe('https://example.com');
    expect(cloneConfig.foregroundColor).toBe('#ff0000');
  });
});
