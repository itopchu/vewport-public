import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type {
  WidgetPluginConfigField,
  WidgetPluginManifest,
} from '@vewport/shared-types';

/**
 * ADR 183 — the host-rendered config form is GENERATED from a plugin manifest's
 * `configSchema`: one control per field type (text/number/boolean/select/color/
 * url), no plugin JS. Edits write into the element's `data.config.config`.
 */

// next-intl echo.
vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => (key: string) => `${ns}.${key}`,
}));

// uiStore is read by PropertySection for collapse persistence.
vi.mock('@/stores/uiStore', () => ({
  useUIStore: (selector: (s: unknown) => unknown) =>
    selector({
      propertySectionOpen: {},
      setPropertySectionOpen: () => undefined,
    }),
}));

const manifestFixture: {
  data: WidgetPluginManifest | undefined;
  isLoading: boolean;
  isError: boolean;
} = { data: undefined, isLoading: false, isError: false };
vi.mock('@/hooks/useWidgetPlugins', () => ({
  useWidgetPluginManifest: () => manifestFixture,
}));

// eslint-disable-next-line import/first
import { WidgetPluginPropertiesSection } from '../WidgetPluginPropertiesSection';

const CONFIG_SCHEMA: WidgetPluginConfigField[] = [
  { key: 'title', label: 'Title', type: 'text', default: 'Hi' },
  { key: 'count', label: 'Count', type: 'number', default: 3 },
  { key: 'bold', label: 'Bold', type: 'boolean', default: true },
  {
    key: 'align',
    label: 'Align',
    type: 'select',
    default: 'left',
    options: [
      { value: 'left', label: 'Left' },
      { value: 'right', label: 'Right' },
    ],
  },
  { key: 'tint', label: 'Tint', type: 'color', default: '#112233' },
  { key: 'feed', label: 'Feed', type: 'url' },
];

function makeManifest(
  configSchema: WidgetPluginConfigField[],
): WidgetPluginManifest {
  return {
    apiVersion: 1,
    id: 'demo',
    name: 'Demo Plugin',
    version: '1.0.0',
    entry: 'index.html',
    size: { w: 300, h: 200 },
    mode: 'sandboxed',
    configSchema,
  };
}

function makeFabricObject(config: Record<string, unknown> = {}): unknown {
  return {
    data: { config: { pluginId: 'demo', version: '1.0.0', config } },
  };
}

describe('WidgetPluginPropertiesSection', () => {
  beforeEach(() => {
    manifestFixture.data = makeManifest(CONFIG_SCHEMA);
    manifestFixture.isLoading = false;
    manifestFixture.isError = false;
  });

  afterEach(() => cleanup());

  it('renders one control per config-schema field', () => {
    const engine = { updateElementProperties: vi.fn() } as never;
    const { getByTestId } = render(
      <WidgetPluginPropertiesSection
        engine={engine}
        id="el-1"
        fabricObject={makeFabricObject()}
      />,
    );
    for (const field of CONFIG_SCHEMA) {
      expect(getByTestId(`plugin-field-${field.key}`)).toBeTruthy();
    }
  });

  it('writes a text edit into data.config.config via the engine', () => {
    const updateElementProperties = vi.fn();
    const engine = { updateElementProperties } as never;
    const { getByTestId } = render(
      <WidgetPluginPropertiesSection
        engine={engine}
        id="el-1"
        fabricObject={makeFabricObject({ title: 'Hi' })}
      />,
    );
    fireEvent.change(getByTestId('plugin-field-title'), {
      target: { value: 'Hello' },
    });
    expect(updateElementProperties).toHaveBeenCalledWith('el-1', {
      data: {
        config: {
          pluginId: 'demo',
          version: '1.0.0',
          config: { title: 'Hello' },
        },
      },
    });
  });

  it('shows an empty-options note when the schema is empty', () => {
    manifestFixture.data = makeManifest([]);
    const engine = { updateElementProperties: vi.fn() } as never;
    const { getByText } = render(
      <WidgetPluginPropertiesSection
        engine={engine}
        id="el-1"
        fabricObject={makeFabricObject()}
      />,
    );
    expect(getByText('designer.widgetPlugin.noOptions')).toBeTruthy();
  });
});
