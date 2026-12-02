'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { FxWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { FieldRow, PropertySection } from './PropertySection';
import { SelectInput } from './SelectInput';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

/**
 * Currency codes the FX provider (Frankfurter — ECB reference rates)
 * supports. Kept in sync with the API proxy; an unsupported pair just
 * renders an error inside the widget, it never crashes the design.
 */
const CURRENCY_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'AUD', label: 'AUD — Australian Dollar' },
  { value: 'BGN', label: 'BGN — Bulgarian Lev' },
  { value: 'BRL', label: 'BRL — Brazilian Real' },
  { value: 'CAD', label: 'CAD — Canadian Dollar' },
  { value: 'CHF', label: 'CHF — Swiss Franc' },
  { value: 'CNY', label: 'CNY — Chinese Yuan' },
  { value: 'CZK', label: 'CZK — Czech Koruna' },
  { value: 'DKK', label: 'DKK — Danish Krone' },
  { value: 'EUR', label: 'EUR — Euro' },
  { value: 'GBP', label: 'GBP — British Pound' },
  { value: 'HKD', label: 'HKD — Hong Kong Dollar' },
  { value: 'HUF', label: 'HUF — Hungarian Forint' },
  { value: 'IDR', label: 'IDR — Indonesian Rupiah' },
  { value: 'ILS', label: 'ILS — Israeli Shekel' },
  { value: 'INR', label: 'INR — Indian Rupee' },
  { value: 'ISK', label: 'ISK — Icelandic Króna' },
  { value: 'JPY', label: 'JPY — Japanese Yen' },
  { value: 'KRW', label: 'KRW — South Korean Won' },
  { value: 'MXN', label: 'MXN — Mexican Peso' },
  { value: 'MYR', label: 'MYR — Malaysian Ringgit' },
  { value: 'NOK', label: 'NOK — Norwegian Krone' },
  { value: 'NZD', label: 'NZD — New Zealand Dollar' },
  { value: 'PHP', label: 'PHP — Philippine Peso' },
  { value: 'PLN', label: 'PLN — Polish Złoty' },
  { value: 'RON', label: 'RON — Romanian Leu' },
  { value: 'SEK', label: 'SEK — Swedish Krona' },
  { value: 'SGD', label: 'SGD — Singapore Dollar' },
  { value: 'THB', label: 'THB — Thai Baht' },
  { value: 'TRY', label: 'TRY — Turkish Lira' },
  { value: 'USD', label: 'USD — US Dollar' },
  { value: 'ZAR', label: 'ZAR — South African Rand' },
];

/**
 * Properties panel for the FX / exchange-rate widget. Mirrors the
 * weather widget: a free-text display label plus the base and quote
 * currency for the pair. The live rate is fetched on the player /
 * preview via the cached `/widgets/data/fx` proxy.
 */
export function FxPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<FxWidgetConfig>(fabricObject);
  const update = (patch: Partial<FxWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  return (
    <PropertySection title="Exchange rate" persistKey="fx">
      <FieldRow label="Label">
        <Input
          value={config.label ?? ''}
          onChange={(e) => update({ label: e.target.value })}
          placeholder="USD → EUR"
          className="h-8 text-xs"
          data-testid="fx-label"
        />
      </FieldRow>
      <FieldRow label="Base">
        <SelectInput
          value={config.baseCurrency ?? 'USD'}
          options={CURRENCY_OPTIONS}
          onCommit={(v) => update({ baseCurrency: v })}
          data-testid="fx-base"
        />
      </FieldRow>
      <FieldRow label="Quote">
        <SelectInput
          value={config.quoteCurrency ?? 'EUR'}
          options={CURRENCY_OPTIONS}
          onCommit={(v) => update({ quoteCurrency: v })}
          data-testid="fx-quote"
        />
      </FieldRow>
    </PropertySection>
  );
}
