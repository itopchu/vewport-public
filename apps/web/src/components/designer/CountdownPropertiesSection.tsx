'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { CountdownWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';
import { AdvancedFields } from './AdvancedFields';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

function toDatetimeLocal(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CountdownPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<CountdownWidgetConfig>(fabricObject);
  const update = (patch: Partial<CountdownWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  return (
    <PropertySection title="Countdown" persistKey="countdown">
      <FieldRow label="Target">
        <Input
          type="datetime-local"
          value={toDatetimeLocal(config.targetDate ?? '')}
          onChange={(e) => {
            const local = e.target.value;
            if (!local) return;
            update({ targetDate: new Date(local).toISOString() });
          }}
          className="h-8 text-xs"
          data-testid="countdown-target"
        />
      </FieldRow>
      <FieldRow label="Label">
        <Input
          value={config.label ?? ''}
          onChange={(e) => update({ label: e.target.value })}
          placeholder="Event starts in"
          className="h-8 text-xs"
          data-testid="countdown-label"
        />
      </FieldRow>
      <AdvancedFields persistKey="countdown-advanced">
        <FieldRow label="Expired msg">
          <Input
            value={config.expiredMessage ?? ''}
            onChange={(e) => update({ expiredMessage: e.target.value })}
            placeholder="Time's up!"
            className="h-8 text-xs"
            data-testid="countdown-expired"
          />
        </FieldRow>
        <FieldRow label="Days">
          <input
            type="checkbox"
            checked={Boolean(config.showDays)}
            onChange={(e) => update({ showDays: e.target.checked })}
            className="h-4 w-4"
            data-testid="countdown-days"
          />
        </FieldRow>
        <FieldRow label="Hours">
          <input
            type="checkbox"
            checked={Boolean(config.showHours)}
            onChange={(e) => update({ showHours: e.target.checked })}
            className="h-4 w-4"
            data-testid="countdown-hours"
          />
        </FieldRow>
        <FieldRow label="Minutes">
          <input
            type="checkbox"
            checked={Boolean(config.showMinutes)}
            onChange={(e) => update({ showMinutes: e.target.checked })}
            className="h-4 w-4"
            data-testid="countdown-minutes"
          />
        </FieldRow>
        <FieldRow label="Seconds">
          <input
            type="checkbox"
            checked={Boolean(config.showSeconds)}
            onChange={(e) => update({ showSeconds: e.target.checked })}
            className="h-4 w-4"
            data-testid="countdown-seconds"
          />
        </FieldRow>
      </AdvancedFields>
    </PropertySection>
  );
}
