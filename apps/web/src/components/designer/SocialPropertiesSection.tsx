'use client';

import type { DesignEngine } from '@vewport/design-engine';
import type { SocialWidgetConfig } from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

type SocialStyle = NonNullable<SocialWidgetConfig['style']>;

const STYLE_OPTIONS: ReadonlyArray<{ value: SocialStyle; label: string }> = [
  { value: 'full', label: 'Full' },
  { value: 'compact', label: 'Compact' },
];

export function SocialPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<SocialWidgetConfig>(fabricObject);
  const update = (patch: Partial<SocialWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const urlValue = config.url ?? '';
  const style: SocialStyle = config.style ?? 'full';
  const urlTrimmed = urlValue.trim();
  const urlIsEmpty = urlTrimmed.length === 0;
  const urlIsInsecure = !urlIsEmpty && !/^https:\/\//i.test(urlTrimmed);

  return (
    <PropertySection title="Social card" persistKey="social">
      <div data-testid="social-properties-section" className="space-y-2">
        <FieldRow label="URL">
          <Input
            value={urlValue}
            onChange={(e) => update({ kind: 'social', url: e.target.value })}
            placeholder="https://example.com/post"
            className="h-8 font-mono text-xs"
            data-testid="social-url-input"
            error={urlIsInsecure}
          />
        </FieldRow>
        {urlIsInsecure && (
          <p className="pl-[5rem] text-2xs text-status-warning">
            URL should start with https:// for secure fetches.
          </p>
        )}
        <FieldRow label="Style">
          <div className="flex gap-2">
            {STYLE_OPTIONS.map((opt) => (
              <label
                key={opt.value}
                className="flex items-center gap-1.5 text-xs text-text-secondary"
              >
                <input
                  type="radio"
                  name={`social-style-${id}`}
                  value={opt.value}
                  checked={style === opt.value}
                  onChange={() => update({ kind: 'social', style: opt.value })}
                  data-testid={`social-style-radio-${opt.value}`}
                  className="h-3 w-3 accent-accent-primary"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </FieldRow>
      </div>
    </PropertySection>
  );
}
