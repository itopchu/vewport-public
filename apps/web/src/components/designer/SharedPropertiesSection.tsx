'use client';

import type { DesignEngine } from '@vewport/design-engine';
import { Input } from '@/components/shared/input';
import { PropertySection, FieldRow } from './PropertySection';
import { NumberInput } from './NumberInput';
import { Slider } from '@/components/shared/slider';
import { readEngineData, readFabricNumber } from './element-data';

interface SharedPropertiesSectionProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

export function SharedPropertiesSection({
  engine,
  id,
  fabricObject,
}: SharedPropertiesSectionProps): JSX.Element {
  const data = readEngineData(fabricObject);
  const left = readFabricNumber(fabricObject, 'left') ?? 0;
  const top = readFabricNumber(fabricObject, 'top') ?? 0;
  const width = readFabricNumber(fabricObject, 'width') ?? 0;
  const height = readFabricNumber(fabricObject, 'height') ?? 0;
  const angle = readFabricNumber(fabricObject, 'angle') ?? 0;
  const opacity = readFabricNumber(fabricObject, 'opacity') ?? 1;
  const scaleX = readFabricNumber(fabricObject, 'scaleX') ?? 1;
  const scaleY = readFabricNumber(fabricObject, 'scaleY') ?? 1;

  return (
    <PropertySection title="Layout" alwaysOpen>
      <FieldRow label="Name">
        <Input
          value={data?.layerName ?? ''}
          onChange={(e) => engine.setLayerName(id, e.target.value)}
          className="h-8 text-sm"
        />
      </FieldRow>
      <FieldRow label="X">
        <NumberInput
          value={Math.round(left)}
          onCommit={(v) => engine.updateElementProperties(id, { left: v })}
          data-testid="prop-x"
        />
      </FieldRow>
      <FieldRow label="Y">
        <NumberInput
          value={Math.round(top)}
          onCommit={(v) => engine.updateElementProperties(id, { top: v })}
          data-testid="prop-y"
        />
      </FieldRow>
      <FieldRow label="Width">
        <NumberInput
          value={Math.round(width * scaleX)}
          onCommit={(v) => {
            if (width > 0) {
              engine.updateElementProperties(id, { scaleX: v / width });
            }
          }}
          min={1}
          data-testid="prop-w"
        />
      </FieldRow>
      <FieldRow label="Height">
        <NumberInput
          value={Math.round(height * scaleY)}
          onCommit={(v) => {
            if (height > 0) {
              engine.updateElementProperties(id, { scaleY: v / height });
            }
          }}
          min={1}
          data-testid="prop-h"
        />
      </FieldRow>
      <FieldRow label="Rotation">
        <Slider
          label="Rotation"
          value={Math.round(angle)}
          onCommit={(v) => engine.updateElementProperties(id, { angle: v })}
          min={0}
          max={360}
          suffix="°"
          data-testid="prop-rot"
        />
      </FieldRow>
      <FieldRow label="Opacity">
        <Slider
          label="Opacity"
          value={Math.round(opacity * 100)}
          onCommit={(v) =>
            engine.updateElementProperties(id, {
              opacity: Math.min(1, Math.max(0, v / 100)),
            })
          }
          min={0}
          max={100}
          suffix="%"
          data-testid="prop-opacity"
        />
      </FieldRow>
    </PropertySection>
  );
}
