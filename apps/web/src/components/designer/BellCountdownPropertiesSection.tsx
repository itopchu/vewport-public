'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { BellCountdownWidgetConfig } from '@vewport/shared-types';
import { Textarea } from '@/components/shared/textarea';
import { ColorInput } from './ColorInput';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const SCHEDULE_PLACEHOLDER = 'Time,Period\n08:00,Period 1\n08:50,Period 2';

const textFieldClass =
  'h-7 w-full rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const checkboxClass =
  'h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary';

/**
 * Bell-countdown property editor. The schedule is a draft-on-blur multi-line
 * field (one `time,label` per line); the small display fields commit
 * immediately.
 */
export function BellCountdownPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<BellCountdownWidgetConfig>(fabricObject);
  const update = (patch: Partial<BellCountdownWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const [scheduleDraft, setScheduleDraft] = useState<string>(
    config.schedule ?? '',
  );
  useEffect(() => {
    setScheduleDraft(config.schedule ?? '');
  }, [config.schedule]);
  const commitSchedule = (): void => {
    if (scheduleDraft !== (config.schedule ?? '')) {
      update({ schedule: scheduleDraft });
    }
  };

  const hasHeader = config.hasHeader ?? true;

  return (
    <PropertySection title="Bell countdown" persistKey="bell">
      <div data-testid="bell-properties-section" className="space-y-2">
        <FieldRow label="Title">
          <input
            type="text"
            value={config.title ?? ''}
            onChange={(e) => update({ title: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <div className="space-y-1">
          <label
            htmlFor={`bell-schedule-${id}`}
            className="text-xs text-text-secondary"
          >
            Bell schedule (time, label)
          </label>
          <Textarea
            id={`bell-schedule-${id}`}
            data-testid="bell-schedule-input"
            value={scheduleDraft}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
              setScheduleDraft(e.target.value)
            }
            onBlur={commitSchedule}
            placeholder={SCHEDULE_PLACEHOLDER}
            rows={7}
            spellCheck={false}
            className="font-mono text-xs"
          />
          <p className="text-3xs text-text-tertiary">
            One bell per line: time (HH:MM), label. Counts down to the next bell
            and rolls over to tomorrow once the day is done.
          </p>
        </div>

        <FieldRow label="Header row">
          <input
            type="checkbox"
            checked={hasHeader}
            onChange={(e) => update({ hasHeader: e.target.checked })}
            className={checkboxClass}
          />
        </FieldRow>

        <FieldRow label="Now prefix">
          <input
            type="text"
            value={config.nowPrefix ?? 'Now'}
            onChange={(e) => update({ nowPrefix: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <FieldRow label="Until prefix">
          <input
            type="text"
            value={config.untilPrefix ?? 'until'}
            onChange={(e) => update({ untilPrefix: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <FieldRow label="Accent">
          <ColorInput
            value={config.accentColor ?? '#6366f1'}
            onCommit={(v) => update({ accentColor: v })}
          />
        </FieldRow>

        <FieldRow label="Text color">
          <ColorInput
            value={config.textColor ?? '#f8fafc'}
            onCommit={(v) => update({ textColor: v })}
          />
        </FieldRow>
      </div>
    </PropertySection>
  );
}
