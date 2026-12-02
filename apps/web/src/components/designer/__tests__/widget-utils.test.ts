import { describe, expect, it, vi } from 'vitest';
import type { DesignEngine } from '@vewport/design-engine';
import { readWidgetConfig, updateWidgetConfig } from '../widget-utils';

interface ClockShape {
  timeFormat: '12h' | '24h';
  showSeconds: boolean;
}

describe('widget-utils', () => {
  it('readWidgetConfig returns the data.config blob typed as partial', () => {
    const fabricObject = {
      data: { id: 'w1', config: { timeFormat: '12h', showSeconds: true } },
    };
    const cfg = readWidgetConfig<ClockShape>(fabricObject);
    expect(cfg.timeFormat).toBe('12h');
    expect(cfg.showSeconds).toBe(true);
  });

  it('readWidgetConfig returns {} when data.config is missing', () => {
    expect(readWidgetConfig({})).toEqual({});
    expect(readWidgetConfig({ data: {} })).toEqual({});
    expect(readWidgetConfig({ data: { config: null } })).toEqual({});
  });

  it('updateWidgetConfig merges the patch into data.config and calls the engine', () => {
    const engine = {
      updateElementProperties: vi.fn(),
    } as unknown as DesignEngine;
    const fabricObject = {
      data: {
        id: 'w2',
        layerName: 'Clock',
        config: { timeFormat: '24h', showSeconds: false, showDate: true },
      },
    };
    updateWidgetConfig(engine, 'w2', fabricObject, { showSeconds: true });
    expect(engine.updateElementProperties).toHaveBeenCalledTimes(1);
    const [id, props] = (
      engine.updateElementProperties as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0]!;
    expect(id).toBe('w2');
    const data = (props as { data: Record<string, unknown> }).data;
    expect(data.id).toBe('w2');
    expect(data.layerName).toBe('Clock');
    expect(data.config).toEqual({
      timeFormat: '24h',
      showSeconds: true,
      showDate: true,
    });
  });

  it('updateWidgetConfig handles missing data.config gracefully', () => {
    const engine = {
      updateElementProperties: vi.fn(),
    } as unknown as DesignEngine;
    const fabricObject = { data: { id: 'w3' } };
    updateWidgetConfig(engine, 'w3', fabricObject, { foo: 'bar' });
    const [, props] = (
      engine.updateElementProperties as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0]!;
    expect((props as { data: { config: unknown } }).data.config).toEqual({
      foo: 'bar',
    });
  });
});
