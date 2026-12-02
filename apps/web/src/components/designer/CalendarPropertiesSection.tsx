'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { CalendarWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { NumberInput } from './NumberInput';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

export function CalendarPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<CalendarWidgetConfig>(fabricObject);
  const update = (patch: Partial<CalendarWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const urlValue = config.icalUrl ?? '';
  const urlTrimmed = urlValue.trim();
  const urlIsEmpty = urlTrimmed.length === 0;
  const urlIsInsecure = !urlIsEmpty && !/^https:\/\//i.test(urlTrimmed);
  const count = Number(config.upcomingCount ?? 5);

  return (
    <PropertySection title="Calendar" persistKey="calendar">
      <div data-testid="calendar-properties-section" className="space-y-2">
        <FieldRow label="iCal URL">
          <Input
            value={urlValue}
            onChange={(e) =>
              update({ kind: 'calendar', icalUrl: e.target.value })
            }
            placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
            className="h-8 font-mono text-xs"
            data-testid="calendar-ical-url-input"
            error={urlIsInsecure}
          />
        </FieldRow>
        {urlIsInsecure && (
          <p className="pl-[5rem] text-2xs text-status-warning">
            URL should start with https:// for secure fetches.
          </p>
        )}
        <FieldRow label="Upcoming">
          <NumberInput
            value={count}
            onCommit={(v) =>
              update({
                kind: 'calendar',
                upcomingCount: Math.max(1, Math.min(20, Math.trunc(v))),
              })
            }
            min={1}
            max={20}
            data-testid="calendar-upcoming-count-input"
          />
        </FieldRow>
      </div>
    </PropertySection>
  );
}
