'use client';

/**
 * Properties-panel fixture harness — DEV/VERIFICATION ONLY.
 *
 * Fabric-canvas element selection in the designer cannot be driven
 * reliably from the test harness, so the standard "select an element →
 * axe/Playwright the live panel" gate can't run. This route renders the
 * real property sections against mock selected-element fixtures + a
 * no-op mock engine — no live canvas — so the authenticated axe gate
 * (both themes) and Playwright interaction tests have a deterministic
 * substrate (verification approach agreed 2026-05-18).
 *
 * Not linked in navigation; returns 404 in production builds.
 */

import { notFound } from 'next/navigation';
import { ElementType } from '@vewport/shared-types';
import type { DesignEngine } from '@vewport/design-engine';
import { DesignerEngineProvider } from '@/components/designer/DesignerEngineContext';
import { PropertiesForm } from '@/components/designer/PropertiesForm';

interface Fixture {
  key: string;
  title: string;
  id: string;
  obj: Record<string, unknown>;
}

function dataFields(
  id: string,
  layerName: string,
  elementType: ElementType,
): Record<string, unknown> {
  return {
    id,
    layerName,
    layerVisible: true,
    layerLocked: false,
    elementType,
  };
}

/** Common Fabric geometry every section's SharedPropertiesSection reads. */
const geometry = {
  left: 120,
  top: 80,
  width: 320,
  height: 180,
  angle: 0,
  opacity: 1,
  scaleX: 1,
  scaleY: 1,
};

const FIXTURES: Fixture[] = [
  {
    key: 'text',
    title: 'Text element',
    id: 'fx-text',
    obj: {
      ...geometry,
      data: dataFields('fx-text', 'Headline', ElementType.TEXT),
      text: 'Welcome to the lobby',
      fontFamily: 'Inter',
      fontSize: 48,
      fontWeight: 600,
      fontStyle: 'normal',
      textAlign: 'left',
      fill: '#1f2937',
      lineHeight: 1.2,
      charSpacing: 0,
    },
  },
  {
    key: 'image',
    title: 'Image element',
    id: 'fx-image',
    obj: {
      ...geometry,
      data: dataFields('fx-image', 'Hero photo', ElementType.IMAGE),
      src: 'https://example.com/hero.jpg',
      objectFit: 'cover',
      borderRadius: 12,
    },
  },
  {
    key: 'video',
    title: 'Video element',
    id: 'fx-video',
    obj: {
      ...geometry,
      data: dataFields('fx-video', 'Promo clip', ElementType.VIDEO),
      src: 'https://example.com/promo.mp4',
      autoplay: true,
      loop: true,
      muted: true,
    },
  },
  {
    key: 'shape',
    title: 'Shape element',
    id: 'fx-shape',
    obj: {
      ...geometry,
      data: dataFields('fx-shape', 'Accent bar', ElementType.SHAPE),
      shapeType: 'rect',
      fill: '#265fe0',
      stroke: '#1c4bb4',
      strokeWidth: 2,
    },
  },
  {
    key: 'widget-clock',
    title: 'Widget — Clock',
    id: 'fx-clock',
    obj: {
      ...geometry,
      data: {
        ...dataFields('fx-clock', 'Lobby clock', ElementType.WIDGET_CLOCK),
        config: { format24h: true, timezone: 'Europe/Amsterdam' },
      },
    },
  },
  {
    key: 'widget-countdown',
    title: 'Widget — Countdown',
    id: 'fx-countdown',
    obj: {
      ...geometry,
      data: {
        ...dataFields(
          'fx-countdown',
          'Launch timer',
          ElementType.WIDGET_COUNTDOWN,
        ),
        config: {
          targetDate: '2026-12-31T23:59:00.000Z',
          label: 'Launch in',
          expiredMessage: "Time's up!",
          showDays: true,
          showHours: true,
          showMinutes: true,
          showSeconds: true,
        },
      },
    },
  },
];

/**
 * Records every engine call so a Playwright test could assert a control
 * dispatched, but otherwise no-ops — there is no canvas. Any method the
 * 15 sections call resolves to a recording no-op, so nothing throws.
 */
function makeMockEngine(fixturesById: Map<string, Record<string, unknown>>): DesignEngine {
  const target = {
    getElement: (id: string): unknown => fixturesById.get(id) ?? null,
  };
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop in t) return (t as Record<string, unknown>)[prop];
      return (): undefined => undefined;
    },
  }) as unknown as DesignEngine;
}

export default function PropertiesHarnessPage(): JSX.Element {
  if (process.env.NODE_ENV === 'production') {
    notFound();
  }

  const byId = new Map(FIXTURES.map((f) => [f.id, f.obj]));
  const engine = makeMockEngine(byId);

  return (
    <DesignerEngineProvider>
      <div className="mx-auto max-w-6xl p-6">
        <header className="mb-6">
          <h1 className="font-display text-2xl font-bold text-text-primary">
            Properties harness
          </h1>
          <p className="mt-1 text-sm text-text-secondary">
            Dev-only. Each card renders the real property sections for a
            mock selected element — the verification substrate for the
            panel rebuild (Fabric selection isn&apos;t harness-drivable).
          </p>
        </header>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {FIXTURES.map((f) => (
            <section
              key={f.key}
              data-testid={`harness-${f.key}`}
              className="rounded-xl border border-border bg-bg-secondary"
            >
              <h2 className="border-b border-border px-4 py-2 text-sm font-semibold text-text-primary">
                {f.title}
              </h2>
              <div className="p-2">
                <PropertiesForm engine={engine} id={f.id} fabricObject={f.obj} />
              </div>
            </section>
          ))}
        </div>
      </div>
    </DesignerEngineProvider>
  );
}
