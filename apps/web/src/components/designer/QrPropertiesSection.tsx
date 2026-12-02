'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { QrWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { FieldRow, PropertySection } from './PropertySection';
import { SelectInput } from './SelectInput';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const EC_OPTIONS = [
  { value: 'L', label: 'Low (L)' },
  { value: 'M', label: 'Medium (M)' },
  { value: 'Q', label: 'Quartile (Q)' },
  { value: 'H', label: 'High (H)' },
] as const;

export function QrPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<QrWidgetConfig>(fabricObject);
  const update = (patch: Partial<QrWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  return (
    <PropertySection title="QR code" persistKey="qr">
      <FieldRow label="Text / URL">
        <Input
          value={config.text ?? ''}
          onChange={(e) => update({ text: e.target.value })}
          placeholder="https://example.com"
          className="h-8 font-mono text-xs"
          data-testid="qr-text"
        />
      </FieldRow>
      <FieldRow label="Foreground">
        <Input
          type="color"
          value={config.foregroundColor ?? '#000000'}
          onChange={(e) => update({ foregroundColor: e.target.value })}
          className="h-8 w-16 p-0"
          data-testid="qr-fg"
        />
      </FieldRow>
      <FieldRow label="Background">
        <Input
          type="color"
          value={config.backgroundColor ?? '#ffffff'}
          onChange={(e) => update({ backgroundColor: e.target.value })}
          className="h-8 w-16 p-0"
          data-testid="qr-bg"
        />
      </FieldRow>
      <FieldRow label="Correction">
        <SelectInput
          value={config.errorCorrection ?? 'M'}
          options={EC_OPTIONS}
          onCommit={(v) => update({ errorCorrection: v })}
          data-testid="qr-ec"
        />
      </FieldRow>
    </PropertySection>
  );
}
