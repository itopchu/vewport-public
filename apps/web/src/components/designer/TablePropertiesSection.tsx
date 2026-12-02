'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { TableWidgetConfig } from '@vewport/shared-types';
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

const CSV_PLACEHOLDER = 'name,role,team\nAlice,Designer,A\nBob,Engineer,B';

/**
 * Track B (Session 6.1) — Table widget property editor.
 *
 * CSV is edited in a monospace textarea. To avoid clobbering the user's
 * in-progress typing on every keystroke, we track local draft state and
 * commit to the engine on blur (matching the ColorInput pattern). The
 * boolean toggles and colour inputs commit immediately.
 */
export function TablePropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<TableWidgetConfig>(fabricObject);
  const update = (patch: Partial<TableWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const [csvDraft, setCsvDraft] = useState<string>(config.csv ?? '');

  // When another mutation updates the engine's CSV (e.g. undo/redo), sync
  // the local draft so the textarea reflects the canonical state.
  useEffect(() => {
    setCsvDraft(config.csv ?? '');
  }, [config.csv]);

  const commitCsv = (): void => {
    if (csvDraft !== (config.csv ?? '')) {
      update({ csv: csvDraft });
    }
  };

  const hasHeader = config.hasHeader ?? true;
  const alternateRowBackground = config.alternateRowBackground ?? true;
  const live = Boolean(config.dataSource);

  return (
    <PropertySection title="Table" persistKey="table">
      <div data-testid="table-properties-section" className="space-y-2">
        <DataSourceFields
          dataSource={config.dataSource}
          refreshMs={config.refreshMs}
          onDataSourceChange={(next) => update({ dataSource: next })}
          onRefreshChange={(ms) => update({ refreshMs: ms })}
          idPrefix="table-data-source"
        />

        <div className="space-y-1">
          <label
            htmlFor={`table-csv-${id}`}
            className="text-xs text-text-secondary"
          >
            {live ? 'Static CSV (used when live data is off)' : 'CSV data'}
          </label>
          <Textarea
            id={`table-csv-${id}`}
            data-testid="table-csv-input"
            value={csvDraft}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
              setCsvDraft(e.target.value)
            }
            onBlur={commitCsv}
            placeholder={CSV_PLACEHOLDER}
            rows={live ? 4 : 10}
            spellCheck={false}
            className="font-mono text-xs"
            disabled={live}
          />
          <p className="text-3xs text-text-tertiary">
            {live
              ? 'A live data source is active — it supersedes this inline CSV.'
              : 'One row per line, cells separated by commas. Quoted cells are not supported.'}
          </p>
        </div>

        <FieldRow label="Header row">
          <input
            type="checkbox"
            data-testid="table-header-checkbox"
            checked={hasHeader}
            onChange={(e) => update({ hasHeader: e.target.checked })}
            className="h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary"
          />
        </FieldRow>

        <FieldRow label="Zebra rows">
          <input
            type="checkbox"
            data-testid="table-alt-row-checkbox"
            checked={alternateRowBackground}
            onChange={(e) =>
              update({ alternateRowBackground: e.target.checked })
            }
            className="h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary"
          />
        </FieldRow>

        <FieldRow label="Header bg">
          <ColorInput
            value={config.headerBackground ?? '#27272a'}
            onCommit={(v) => update({ headerBackground: v })}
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
