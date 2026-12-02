'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { WeatherWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { NumberInput } from './NumberInput';
import { FieldRow, PropertySection } from './PropertySection';
import { SelectInput } from './SelectInput';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const UNIT_OPTIONS = [
  { value: 'metric', label: 'Celsius / km h' },
  { value: 'imperial', label: 'Fahrenheit / mph' },
] as const;

export function WeatherPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<WeatherWidgetConfig>(fabricObject);
  const update = (patch: Partial<WeatherWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  return (
    <PropertySection title="Weather" persistKey="weather">
      <FieldRow label="Label">
        <Input
          value={config.locationLabel ?? ''}
          onChange={(e) => update({ locationLabel: e.target.value })}
          placeholder="Istanbul"
          className="h-8 text-xs"
          data-testid="weather-label"
        />
      </FieldRow>
      <FieldRow label="Latitude">
        <NumberInput
          value={Number(config.latitude ?? 0)}
          onCommit={(v) => update({ latitude: v })}
          step={0.0001}
          min={-90}
          max={90}
          data-testid="weather-lat"
        />
      </FieldRow>
      <FieldRow label="Longitude">
        <NumberInput
          value={Number(config.longitude ?? 0)}
          onCommit={(v) => update({ longitude: v })}
          step={0.0001}
          min={-180}
          max={180}
          data-testid="weather-lon"
        />
      </FieldRow>
      <FieldRow label="Units">
        <SelectInput
          value={config.units ?? 'metric'}
          options={UNIT_OPTIONS}
          onCommit={(v) => update({ units: v })}
          data-testid="weather-units"
        />
      </FieldRow>
    </PropertySection>
  );
}
