'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { ChartType, ChartWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Textarea } from '@/components/shared/textarea';
import { ColorInput } from './ColorInput';
import { DataSourceFields } from './DataSourceFields';
import { NumberInput } from './NumberInput';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const CSV_PLACEHOLDER = 'Quarter,Revenue\nQ1,42\nQ2,55\nQ3,61\nQ4,78';

/**
 * P1c — Chart widget property editor. A live {@link DataSourceFields} sub-form
 * (shared with the table widget) feeds the chart; when no data source is set,
 * an inline CSV fallback is charted so a freshly-dropped chart shows data
 * immediately. The renderer hand-draws the SVG identically in the designer and
 * the player.
 */
export function ChartPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<ChartWidgetConfig>(fabricObject);
  const update = (patch: Partial<ChartWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const [csvDraft, setCsvDraft] = useState<string>(config.csv ?? '');
  useEffect(() => {
    setCsvDraft(config.csv ?? '');
  }, [config.csv]);
  const commitCsv = (): void => {
    if (csvDraft !== (config.csv ?? '')) update({ csv: csvDraft });
  };

  const live = Boolean(config.dataSource);
  const chartType: ChartType = config.chartType ?? 'bar';
  const showValues = config.showValues ?? true;

  return (
    <PropertySection title="Chart" persistKey="chart">
      <div data-testid="chart-properties-section" className="space-y-2">
        <FieldRow label="Type">
          <Select
            value={chartType}
            onChange={(e) =>
              update({ chartType: e.target.value as ChartType })
            }
            className="h-8 text-xs"
            data-testid="chart-type"
          >
            <option value="bar">Bar</option>
            <option value="line">Line</option>
            <option value="pie">Pie</option>
          </Select>
        </FieldRow>

        <FieldRow label="Title">
          <Input
            value={config.title ?? ''}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="Chart title (optional)"
            className="h-8 text-xs"
            data-testid="chart-title"
          />
        </FieldRow>

        <DataSourceFields
          dataSource={config.dataSource}
          refreshMs={config.refreshMs}
          onDataSourceChange={(next) => update({ dataSource: next })}
          onRefreshChange={(ms) => update({ refreshMs: ms })}
          idPrefix="chart-data-source"
        />

        <div className="grid grid-cols-2 gap-2">
          <FieldRow label="Label col">
            <NumberInput
              value={config.labelColumn ?? 0}
              onCommit={(v) =>
                update({ labelColumn: Math.max(0, Math.trunc(v)) })
              }
              min={0}
              data-testid="chart-label-column"
            />
          </FieldRow>
          <FieldRow label="Value col">
            <NumberInput
              value={config.valueColumn ?? 1}
              onCommit={(v) =>
                update({ valueColumn: Math.max(0, Math.trunc(v)) })
              }
              min={0}
              data-testid="chart-value-column"
            />
          </FieldRow>
        </div>

        <FieldRow label="Color">
          <ColorInput
            value={config.color ?? '#6366f1'}
            onCommit={(v) => update({ color: v })}
          />
        </FieldRow>

        <FieldRow label="Show values">
          <input
            type="checkbox"
            checked={showValues}
            onChange={(e) => update({ showValues: e.target.checked })}
            className="h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary"
            data-testid="chart-show-values"
          />
        </FieldRow>

        <div className="space-y-1">
          <label
            htmlFor={`chart-csv-${id}`}
            className="text-xs text-text-secondary"
          >
            {live ? 'Static CSV (used when live data is off)' : 'CSV data'}
          </label>
          <Textarea
            id={`chart-csv-${id}`}
            data-testid="chart-csv-input"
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
            {live
              ? 'A live data source is active — it supersedes this inline CSV.'
              : 'One column of labels + one column of numbers. First row treated as a header.'}
          </p>
        </div>
      </div>
    </PropertySection>
  );
}
