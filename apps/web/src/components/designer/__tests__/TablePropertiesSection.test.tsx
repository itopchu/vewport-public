import * as React from 'react';
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { DesignEngine } from '@vewport/design-engine';
import { TablePropertiesSection } from '../TablePropertiesSection';

interface EngineStub {
  updateElementProperties: Mock;
}

interface FabricObjectStub {
  data: {
    id: string;
    layerName?: string;
    config: Record<string, unknown>;
  };
}

function makeEngine(): EngineStub {
  return { updateElementProperties: vi.fn() };
}

function makeFabricObject(
  config: Record<string, unknown> = {},
): FabricObjectStub {
  return {
    data: {
      id: 'w-table-1',
      layerName: 'Table',
      config: {
        kind: 'table',
        csv: 'a,b\n1,2',
        hasHeader: true,
        alternateRowBackground: true,
        ...config,
      },
    },
  };
}

afterEach(() => {
  cleanup();
});

describe('TablePropertiesSection', () => {
  it('renders the CSV textarea and both checkboxes', () => {
    const engine = makeEngine();
    const fabricObject = makeFabricObject();
    const { getByTestId } = render(
      <TablePropertiesSection
        engine={engine as unknown as DesignEngine}
        id="w-table-1"
        fabricObject={fabricObject}
      />,
    );
    expect(getByTestId('table-properties-section')).toBeDefined();
    const csv = getByTestId('table-csv-input') as HTMLTextAreaElement;
    expect(csv).toBeDefined();
    expect(csv.value).toBe('a,b\n1,2');
    expect(
      (getByTestId('table-header-checkbox') as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (getByTestId('table-alt-row-checkbox') as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('commits new CSV text via engine.updateElementProperties on blur', () => {
    const engine = makeEngine();
    const fabricObject = makeFabricObject();
    const { getByTestId } = render(
      <TablePropertiesSection
        engine={engine as unknown as DesignEngine}
        id="w-table-1"
        fabricObject={fabricObject}
      />,
    );
    const csv = getByTestId('table-csv-input') as HTMLTextAreaElement;
    fireEvent.change(csv, { target: { value: 'x,y,z\n1,2,3\n4,5,6' } });
    expect(engine.updateElementProperties).not.toHaveBeenCalled();
    fireEvent.blur(csv);
    expect(engine.updateElementProperties).toHaveBeenCalledTimes(1);
    const [id, props] = engine.updateElementProperties.mock.calls[0] as [
      string,
      { data: { config: { csv: string } } },
    ];
    expect(id).toBe('w-table-1');
    expect(props.data.config.csv).toBe('x,y,z\n1,2,3\n4,5,6');
  });

  it('toggles hasHeader via engine.updateElementProperties immediately', () => {
    const engine = makeEngine();
    const fabricObject = makeFabricObject();
    const { getByTestId } = render(
      <TablePropertiesSection
        engine={engine as unknown as DesignEngine}
        id="w-table-1"
        fabricObject={fabricObject}
      />,
    );
    const checkbox = getByTestId('table-header-checkbox') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(engine.updateElementProperties).toHaveBeenCalledTimes(1);
    const [id, props] = engine.updateElementProperties.mock.calls[0] as [
      string,
      { data: { config: { hasHeader: boolean } } },
    ];
    expect(id).toBe('w-table-1');
    expect(props.data.config.hasHeader).toBe(false);
  });
});
