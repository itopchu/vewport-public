'use client';

import { ArrowDown, ArrowDownLeft, ArrowDownRight, ArrowRight } from 'lucide-react';
import type { DesignEngine } from '@vewport/design-engine';
import { cn } from '@/lib/utils';
import { PropertySection, FieldRow } from './PropertySection';
import { NumberInput } from './NumberInput';
import { ColorInput } from './ColorInput';
import { readFabricNumber, readFabricString } from './element-data';

interface ShapePropertiesSectionProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

/** Quick-pick gradient directions, in the engine's UI angle convention
 * (0° = left→right, 90° = top→bottom, clockwise). */
const DIRECTION_PRESETS = [
  { angle: 0, label: 'Left to right', Icon: ArrowRight },
  { angle: 45, label: 'Top-left to bottom-right', Icon: ArrowDownRight },
  { angle: 90, label: 'Top to bottom', Icon: ArrowDown },
  { angle: 135, label: 'Top-right to bottom-left', Icon: ArrowDownLeft },
] as const;

export function ShapePropertiesSection({
  engine,
  id,
  fabricObject,
}: ShapePropertiesSectionProps): JSX.Element {
  const stroke = readFabricString(fabricObject, 'stroke') ?? 'transparent';
  const strokeWidth = readFabricNumber(fabricObject, 'strokeWidth') ?? 0;
  const rx = readFabricNumber(fabricObject, 'rx') ?? 0;
  // Corner radius is only meaningful for a rectangle. Fabric exposes the
  // lowercased class name as `type` ('rect' | 'ellipse' | 'triangle' |
  // 'line'); on an ellipse `rx`/`ry` are the ellipse RADII (not corner
  // rounding), so showing the field there would corrupt the shape — gate
  // it to rectangles only.
  const fabricType = readFabricString(fabricObject, 'type');
  const isRectangle = fabricType === 'rect';
  // Gradient fills round-trip to the player ONLY on the div-rendered shapes
  // (rect, ellipse). Triangle/line/polygon are SVG-painted and the renderer
  // collapses a gradient to its first stop — so a gradient there would look
  // different on screen than in the editor. Offer gradient authoring on the
  // parity-safe shapes only.
  const supportsGradient = fabricType === 'rect' || fabricType === 'ellipse';

  // Decode the live fill (a plain colour string OR a serialised gradient) so
  // the controls reflect whichever mode is active. The panel re-renders on
  // every canvas mutation (canvasVersion), so this stays in sync.
  const fillDesc = engine.getElementFill(id) ?? { kind: 'solid' as const, color: '#000000' };
  const mode: 'solid' | 'gradient' = fillDesc.kind;
  const startColor =
    fillDesc.kind === 'gradient' ? fillDesc.stops[0]?.color ?? '#000000' : fillDesc.color;
  const endColor =
    fillDesc.kind === 'gradient'
      ? fillDesc.stops[fillDesc.stops.length - 1]?.color ?? '#ffffff'
      : '#ffffff';
  const angle = fillDesc.kind === 'gradient' ? fillDesc.angle : 90;

  const update = (props: Record<string, unknown>): void =>
    engine.updateElementProperties(id, props);

  const applyGradient = (a: number, start: string, end: string): void =>
    engine.setElementGradient(id, a, [
      { offset: 0, color: start },
      { offset: 1, color: end },
    ]);

  const setMode = (next: 'solid' | 'gradient'): void => {
    if (next === mode) return;
    if (next === 'gradient') {
      // Seed a SECOND stop that is guaranteed to differ from the current fill,
      // so toggling to Gradient always shows a visible change — a white shape
      // would otherwise seed an invisible white→white gradient.
      const seedEnd =
        fillDesc.kind === 'gradient'
          ? endColor
          : startColor.trim().toLowerCase().replace(/^#fff$/, '#ffffff') === '#ffffff'
            ? '#000000'
            : '#ffffff';
      applyGradient(90, startColor, seedEnd);
    } else {
      update({ fill: startColor });
    }
  };

  return (
    <PropertySection title="Shape" persistKey="shape">
      <FieldRow label="Fill">
        {supportsGradient ? (
          <div
            role="tablist"
            aria-label="Fill type"
            className="inline-flex self-start rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-0.5"
          >
            {(['solid', 'gradient'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                data-testid={`fill-mode-${m}`}
                onClick={() => setMode(m)}
                className={cn(
                  'rounded px-3 py-1 text-2xs font-medium uppercase tracking-wide capitalize transition-colors',
                  mode === m
                    ? 'bg-[color:var(--accent)] text-[color:var(--text-on-brand)]'
                    : 'text-[color:var(--text-2)] hover:text-[color:var(--text-1)]',
                )}
              >
                {m}
              </button>
            ))}
          </div>
        ) : (
          <ColorInput value={startColor} onCommit={(v) => update({ fill: v })} />
        )}
      </FieldRow>

      {supportsGradient && mode === 'solid' ? (
        <FieldRow label="Color">
          <ColorInput value={startColor} onCommit={(v) => update({ fill: v })} />
        </FieldRow>
      ) : null}

      {supportsGradient && mode === 'gradient' ? (
        <>
          <FieldRow label="From">
            <ColorInput
              value={startColor}
              onCommit={(v) => applyGradient(angle, v, endColor)}
            />
          </FieldRow>
          <FieldRow label="To">
            <ColorInput
              value={endColor}
              onCommit={(v) => applyGradient(angle, startColor, v)}
            />
          </FieldRow>
          <FieldRow label="Angle">
            <div className="flex items-center gap-2">
              <NumberInput
                value={Math.round(angle)}
                onCommit={(v) => applyGradient(((v % 360) + 360) % 360, startColor, endColor)}
                min={0}
                max={360}
                step={15}
                suffix="°"
              />
              <div className="inline-flex rounded-md border border-[color:var(--border-1)] bg-[color:var(--surface-2)] p-0.5">
                {DIRECTION_PRESETS.map(({ angle: a, label, Icon }) => (
                  <button
                    key={a}
                    type="button"
                    title={label}
                    aria-label={label}
                    aria-pressed={Math.round(angle) === a}
                    data-testid={`gradient-dir-${a}`}
                    onClick={() => applyGradient(a, startColor, endColor)}
                    className={cn(
                      'rounded p-1 transition-colors',
                      Math.round(angle) === a
                        ? 'bg-[color:var(--accent)] text-[color:var(--text-on-brand)]'
                        : 'text-[color:var(--text-3)] hover:text-[color:var(--text-1)]',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </button>
                ))}
              </div>
            </div>
          </FieldRow>
        </>
      ) : null}

      <FieldRow label="Stroke">
        <ColorInput
          value={stroke === 'transparent' ? '#000000' : stroke}
          onCommit={(v) => update({ stroke: v })}
        />
      </FieldRow>
      <FieldRow label="Width">
        <NumberInput
          value={Math.round(strokeWidth)}
          onCommit={(v) => update({ strokeWidth: v })}
          min={0}
          suffix="px"
        />
      </FieldRow>
      {isRectangle ? (
        <FieldRow label="Radius">
          <NumberInput
            value={Math.round(rx)}
            onCommit={(v) => update({ rx: v, ry: v })}
            min={0}
            suffix="px"
          />
        </FieldRow>
      ) : null}
    </PropertySection>
  );
}
