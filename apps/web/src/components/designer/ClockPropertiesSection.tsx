'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { ClockWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { FieldRow, PropertySection } from './PropertySection';
import { SelectInput } from './SelectInput';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const FORMAT_OPTIONS = [
  { value: '24h', label: '24 hour' },
  { value: '12h', label: '12 hour' },
] as const;

export function ClockPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<ClockWidgetConfig>(fabricObject);
  const update = (patch: Partial<ClockWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  return (
    <PropertySection title="Clock" persistKey="clock">
      <FieldRow label="Time format">
        <SelectInput
          value={config.timeFormat ?? '24h'}
          options={FORMAT_OPTIONS}
          onCommit={(v) => update({ timeFormat: v })}
          data-testid="clock-time-format"
        />
      </FieldRow>
      <FieldRow label="Seconds">
        <input
          type="checkbox"
          checked={Boolean(config.showSeconds)}
          onChange={(e) => update({ showSeconds: e.target.checked })}
          data-testid="clock-show-seconds"
          className="h-4 w-4"
        />
      </FieldRow>
      <FieldRow label="Date">
        <input
          type="checkbox"
          checked={Boolean(config.showDate)}
          onChange={(e) => update({ showDate: e.target.checked })}
          data-testid="clock-show-date"
          className="h-4 w-4"
        />
      </FieldRow>
      <FieldRow label="Timezone">
        <Input
          value={config.timezone ?? 'local'}
          onChange={(e) => update({ timezone: e.target.value || 'local' })}
          placeholder="local or IANA (e.g. America/New_York)"
          className="h-8 font-mono text-xs"
          data-testid="clock-timezone"
        />
      </FieldRow>
    </PropertySection>
  );
}
