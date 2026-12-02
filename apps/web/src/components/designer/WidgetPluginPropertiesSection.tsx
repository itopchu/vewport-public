'use client';

import { useTranslations } from 'next-intl';
import type { DesignEngine } from '@vewport/design-engine';
import type {
  WidgetPluginConfigField,
  WidgetPluginElementData,
} from '@vewport/shared-types';
import { Input } from '@/components/shared/input';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { useWidgetPluginManifest } from '@/hooks/useWidgetPlugins';
import { FieldRow, PropertySection } from './PropertySection';
import { SelectInput } from './SelectInput';
import { NumberInput } from './NumberInput';
import { ColorInput } from './ColorInput';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

/** Read the `{pluginId, version, config}` payload off a plugin element. */
function readPluginData(fabricObject: unknown): WidgetPluginElementData | null {
  const data = (fabricObject as { data?: Record<string, unknown> }).data ?? {};
  const raw = data.config;
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<WidgetPluginElementData>;
  if (typeof candidate.pluginId !== 'string') return null;
  return {
    pluginId: candidate.pluginId,
    version: typeof candidate.version === 'string' ? candidate.version : '',
    config:
      candidate.config && typeof candidate.config === 'object'
        ? (candidate.config as Record<string, unknown>)
        : {},
  };
}

/** Merge a patch into the element's nested `data.config.config` and commit. */
function updatePluginConfig(
  engine: DesignEngine,
  id: string,
  fabricObject: unknown,
  patch: Record<string, unknown>,
): void {
  const data = (fabricObject as { data?: Record<string, unknown> }).data ?? {};
  const elementData = (data.config as WidgetPluginElementData | undefined) ?? {
    pluginId: '',
    version: '',
    config: {},
  };
  engine.updateElementProperties(id, {
    data: {
      ...data,
      config: {
        ...elementData,
        config: { ...elementData.config, ...patch },
      },
    },
  });
}

/**
 * ADR 183 — host-rendered config form for a placed WIDGET_PLUGIN element. The
 * form is GENERATED from the plugin manifest's `configSchema` (fetched by id);
 * NO plugin JavaScript runs in the dashboard. Each field writes into the
 * element's `data.config.config`. The real sandboxed render is player-only.
 */
export function WidgetPluginPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element | null {
  const t = useTranslations('designer.widgetPlugin');
  const pluginData = readPluginData(fabricObject);
  const {
    data: manifest,
    isLoading,
    isError,
    error: manifestError,
    refetch: refetchManifest,
  } = useWidgetPluginManifest(pluginData?.pluginId ?? null);

  if (!pluginData) return null;

  const config = pluginData.config;
  const setValue = (key: string, value: unknown): void =>
    updatePluginConfig(engine, id, fabricObject, { [key]: value });

  return (
    <PropertySection
      title={manifest?.name ?? t('title')}
      persistKey="widget-plugin"
    >
      {isLoading ? (
        <div className="flex items-center justify-center py-3">
          <LoadingSpinner size={16} label={t('loading')} />
        </div>
      ) : isError ? (
        <QueryError
          testId="widget-plugin-manifest-error"
          message={t('loadError')}
          error={manifestError}
          onRetry={() => void refetchManifest()}
        />
      ) : !manifest ? (
        <p className="py-2 text-xs text-error-400" role="alert">
          {t('loadError')}
        </p>
      ) : manifest.configSchema.length === 0 ? (
        <p className="py-2 text-xs text-text-tertiary">{t('noOptions')}</p>
      ) : (
        manifest.configSchema.map((field) => (
          <FieldRow key={field.key} label={field.label}>
            {renderField(field, config[field.key], setValue)}
          </FieldRow>
        ))
      )}
    </PropertySection>
  );
}

function renderField(
  field: WidgetPluginConfigField,
  value: unknown,
  setValue: (key: string, value: unknown) => void,
): JSX.Element {
  switch (field.type) {
    case 'number': {
      const current =
        typeof value === 'number'
          ? value
          : typeof field.default === 'number'
            ? field.default
            : 0;
      return (
        <NumberInput
          value={current}
          onCommit={(v) => setValue(field.key, v)}
          data-testid={`plugin-field-${field.key}`}
        />
      );
    }
    case 'boolean': {
      const current =
        typeof value === 'boolean'
          ? value
          : typeof field.default === 'boolean'
            ? field.default
            : false;
      return (
        <input
          type="checkbox"
          checked={current}
          onChange={(e) => setValue(field.key, e.target.checked)}
          data-testid={`plugin-field-${field.key}`}
          className="h-4 w-4"
        />
      );
    }
    case 'select': {
      const options = field.options ?? [];
      const fallback =
        typeof field.default === 'string'
          ? field.default
          : (options[0]?.value ?? '');
      const current = typeof value === 'string' ? value : fallback;
      return (
        <SelectInput
          value={current}
          options={options}
          onCommit={(v) => setValue(field.key, v)}
          data-testid={`plugin-field-${field.key}`}
        />
      );
    }
    case 'color': {
      const current =
        typeof value === 'string'
          ? value
          : typeof field.default === 'string'
            ? field.default
            : '#000000';
      return (
        <div data-testid={`plugin-field-${field.key}`}>
          <ColorInput
            value={current}
            onCommit={(v) => setValue(field.key, v)}
          />
        </div>
      );
    }
    case 'url':
    case 'text':
    default: {
      const current =
        typeof value === 'string'
          ? value
          : typeof field.default === 'string'
            ? field.default
            : '';
      return (
        <Input
          type={field.type === 'url' ? 'url' : 'text'}
          value={current}
          onChange={(e) => setValue(field.key, e.target.value)}
          className="h-8 text-xs"
          data-testid={`plugin-field-${field.key}`}
        />
      );
    }
  }
}
