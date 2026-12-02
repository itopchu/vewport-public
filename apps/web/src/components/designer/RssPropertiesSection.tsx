'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { RssWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { NumberInput } from './NumberInput';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

export function RssPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<RssWidgetConfig>(fabricObject);
  const update = (patch: Partial<RssWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  return (
    <PropertySection title="RSS Feed" persistKey="rss">
      <FieldRow label="Feed URL">
        <Input
          value={config.feedUrl ?? ''}
          onChange={(e) => update({ feedUrl: e.target.value })}
          placeholder="https://hnrss.org/frontpage"
          className="h-8 font-mono text-xs"
          data-testid="rss-feed-url"
        />
      </FieldRow>
      <FieldRow label="Max items">
        <NumberInput
          value={Number(config.maxItems ?? 5)}
          onCommit={(v) => update({ maxItems: Math.max(1, Math.min(20, v)) })}
          min={1}
          max={20}
          data-testid="rss-max-items"
        />
      </FieldRow>
      <FieldRow label="Rotate every">
        <NumberInput
          value={Number(config.itemRotationMs ?? 5000)}
          onCommit={(v) => update({ itemRotationMs: Math.max(1500, v) })}
          step={500}
          min={1500}
          suffix="ms"
          data-testid="rss-rotation-ms"
        />
      </FieldRow>
    </PropertySection>
  );
}
