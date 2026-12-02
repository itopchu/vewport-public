'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { MenuBoardWidgetConfig } from '@vewport/shared-types';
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

const CSV_PLACEHOLDER =
  'Section,Item,Price,Description,86\nMains,Margherita,12,Basil,\nDrinks,Espresso,3,,';

const numberFieldClass =
  'h-7 w-16 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const textFieldClass =
  'h-7 w-full rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const currencyFieldClass =
  'h-7 w-16 rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const checkboxClass =
  'h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary';

/**
 * Menu-board widget property editor. Mirrors the queue/table draft-CSV-on-blur
 * pattern; the column-role and display fields commit immediately. A column set
 * to a negative index is disabled (no section grouping, no price, etc.).
 */
export function MenuPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<MenuBoardWidgetConfig>(fabricObject);
  const update = (patch: Partial<MenuBoardWidgetConfig>): void =>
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

  const colField = (
    label: string,
    key: keyof MenuBoardWidgetConfig,
    fallback: number,
  ): JSX.Element => (
    <FieldRow label={label}>
      <input
        type="number"
        min={-1}
        value={(config[key] as number | undefined) ?? fallback}
        onChange={(e) =>
          update({ [key]: Math.trunc(Number(e.target.value)) || 0 } as Partial<MenuBoardWidgetConfig>)
        }
        className={numberFieldClass}
      />
    </FieldRow>
  );

  return (
    <PropertySection title="Menu" persistKey="menu">
      <div data-testid="menu-properties-section" className="space-y-2">
        <DataSourceFields
          dataSource={config.dataSource}
          refreshMs={config.refreshMs}
          onDataSourceChange={(next) => update({ dataSource: next })}
          onRefreshChange={(ms) => update({ refreshMs: ms })}
          idPrefix="menu-data-source"
        />

        <FieldRow label="Title">
          <input
            type="text"
            value={config.title ?? ''}
            onChange={(e) => update({ title: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <div className="space-y-1">
          <label htmlFor={`menu-csv-${id}`} className="text-xs text-text-secondary">
            {live
              ? 'Static CSV (used when live data is off)'
              : 'CSV data (section, item, price, description, 86)'}
          </label>
          <Textarea
            id={`menu-csv-${id}`}
            data-testid="menu-csv-input"
            value={csvDraft}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
              setCsvDraft(e.target.value)
            }
            onBlur={commitCsv}
            placeholder={CSV_PLACEHOLDER}
            rows={live ? 3 : 7}
            spellCheck={false}
            className="font-mono text-xs"
            disabled={live}
          />
          <p className="text-3xs text-text-tertiary">
            A non-empty cell in the sold-out column tags the item “86”. Set a
            column to -1 to hide it.
          </p>
        </div>

        {colField('Section col', 'sectionColumn', 0)}
        {colField('Item col', 'nameColumn', 1)}
        {colField('Price col', 'priceColumn', 2)}
        {colField('Description col', 'descriptionColumn', 3)}
        {colField('Sold-out col', 'soldOutColumn', 4)}

        <FieldRow label="Currency">
          <input
            type="text"
            value={config.currency ?? ''}
            onChange={(e) => update({ currency: e.target.value })}
            maxLength={3}
            placeholder="$"
            className={currencyFieldClass}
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

        <FieldRow label="Accent">
          <ColorInput
            value={config.accentColor ?? '#f59e0b'}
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
