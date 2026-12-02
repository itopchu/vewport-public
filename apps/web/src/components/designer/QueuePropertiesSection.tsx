'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { QueueWidgetConfig } from '@vewport/shared-types';
import { Textarea } from '@/components/shared/textarea';
import { ColorInput } from './ColorInput';
import { DataSourceFields } from './DataSourceFields';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const CSV_PLACEHOLDER = 'Ticket,Please go to\nA23,Room 4\nA24,Room 2';

const numberFieldClass =
  'h-7 w-16 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const textFieldClass =
  'h-7 w-full rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const checkboxClass =
  'h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary';

/**
 * Now-serving / queue widget property editor. Mirrors the table editor's
 * draft-CSV-on-blur pattern; the column-role + display fields commit
 * immediately. Deliberately TICKET-ONLY — there is no name column, so the
 * board can never display a patient name.
 */
export function QueuePropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<QueueWidgetConfig>(fabricObject);
  const update = (patch: Partial<QueueWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const [csvDraft, setCsvDraft] = useState<string>(config.csv ?? '');
  useEffect(() => {
    setCsvDraft(config.csv ?? '');
  }, [config.csv]);
  const commitCsv = (): void => {
    if (csvDraft !== (config.csv ?? '')) {
      update({ csv: csvDraft });
    }
  };

  const live = Boolean(config.dataSource);
  const hasHeader = config.hasHeader ?? true;
  const flashOnChange = config.flashOnChange ?? true;

  return (
    <PropertySection title="Now serving" persistKey="queue">
      <div data-testid="queue-properties-section" className="space-y-2">
        <DataSourceFields
          dataSource={config.dataSource}
          refreshMs={config.refreshMs}
          onDataSourceChange={(next) => update({ dataSource: next })}
          onRefreshChange={(ms) => update({ refreshMs: ms })}
          idPrefix="queue-data-source"
        />

        <FieldRow label="Title">
          <input
            type="text"
            value={config.title ?? 'Now serving'}
            onChange={(e) => update({ title: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <div className="space-y-1">
          <label
            htmlFor={`queue-csv-${id}`}
            className="text-xs text-text-secondary"
          >
            {live
              ? 'Static CSV (used when live data is off)'
              : 'CSV data (ticket, destination)'}
          </label>
          <Textarea
            id={`queue-csv-${id}`}
            data-testid="queue-csv-input"
            value={csvDraft}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
              setCsvDraft(e.target.value)
            }
            onBlur={commitCsv}
            placeholder={CSV_PLACEHOLDER}
            rows={live ? 3 : 6}
            spellCheck={false}
            className="font-mono text-xs"
            disabled={live}
          />
          <p className="text-3xs text-text-tertiary">
            The first row is the current call. Ticket-only — no name column.
          </p>
        </div>

        <FieldRow label="Ticket col">
          <input
            type="number"
            min={0}
            value={config.ticketColumn ?? 0}
            onChange={(e) =>
              update({ ticketColumn: Math.max(0, Number(e.target.value) || 0) })
            }
            className={numberFieldClass}
          />
        </FieldRow>

        <FieldRow label="Destination col">
          <input
            type="number"
            min={0}
            value={config.destinationColumn ?? 1}
            onChange={(e) =>
              update({
                destinationColumn: Math.max(0, Number(e.target.value) || 0),
              })
            }
            className={numberFieldClass}
          />
        </FieldRow>

        <FieldRow label="Recent calls">
          <input
            type="number"
            min={0}
            max={12}
            value={config.recentCount ?? 4}
            onChange={(e) =>
              update({
                recentCount: Math.max(0, Math.min(12, Number(e.target.value) || 0)),
              })
            }
            className={numberFieldClass}
          />
        </FieldRow>

        <FieldRow label="Header row">
          <input
            type="checkbox"
            checked={hasHeader}
            onChange={(e) => update({ hasHeader: e.target.checked })}
            className={checkboxClass}
          />
        </FieldRow>

        <FieldRow label="Flash on change">
          <input
            type="checkbox"
            checked={flashOnChange}
            onChange={(e) => update({ flashOnChange: e.target.checked })}
            className={checkboxClass}
          />
        </FieldRow>

        <FieldRow label="Accent">
          <ColorInput
            value={config.accentColor ?? '#10b981'}
            onCommit={(v) => update({ accentColor: v })}
          />
        </FieldRow>

        <FieldRow label="Text color">
          <ColorInput
            value={config.textColor ?? '#e4e4e7'}
            onCommit={(v) => update({ textColor: v })}
          />
        </FieldRow>
      </div>
    </PropertySection>
  );
}
