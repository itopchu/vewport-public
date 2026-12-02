import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Slider } from '../slider';

afterEach(cleanup);

describe('Slider', () => {
  it('renders an accessibly-named range + numeric companion with end labels', () => {
    const { getByTestId, getAllByLabelText } = render(
      <Slider
        label="Rotation"
        value={45}
        onCommit={vi.fn()}
        min={0}
        max={360}
        suffix="°"
        data-testid="rot"
      />,
    );
    // Both the range and the numeric field expose the same accessible name.
    const named = getAllByLabelText('Rotation');
    expect(named).toHaveLength(2);
    const wrap = getByTestId('rot');
    expect(wrap.textContent).toContain('0°');
    expect(wrap.textContent).toContain('360°');
    const num = getByTestId('rot-input') as HTMLInputElement;
    expect(num.value).toBe('45');
  });

  it('commits a clamped value from the numeric field on blur', () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(
      <Slider
        label="Opacity"
        value={50}
        onCommit={onCommit}
        min={0}
        max={100}
        data-testid="op"
      />,
    );
    const num = getByTestId('op-input') as HTMLInputElement;
    fireEvent.change(num, { target: { value: '250' } });
    fireEvent.blur(num);
    expect(onCommit).toHaveBeenCalledWith(100); // clamped to max
    expect(num.value).toBe('100');
  });

  it('snaps committed values to the nearest multiple', () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(
      <Slider
        label="Rotation"
        value={0}
        onCommit={onCommit}
        min={0}
        max={360}
        snap={90}
        data-testid="rot"
      />,
    );
    const num = getByTestId('rot-input') as HTMLInputElement;
    fireEvent.change(num, { target: { value: '110' } });
    fireEvent.blur(num);
    expect(onCommit).toHaveBeenCalledWith(90); // 110 → nearest 90
  });

  it('fires onCommit live while dragging the range (snapped)', () => {
    const onCommit = vi.fn();
    const { getByTestId } = render(
      <Slider
        label="Rotation"
        value={0}
        onCommit={onCommit}
        min={0}
        max={360}
        snap={90}
        data-testid="rot"
      />,
    );
    const range = getByTestId('rot').querySelector(
      'input[type="range"]',
    ) as HTMLInputElement;
    fireEvent.change(range, { target: { value: '200' } });
    expect(onCommit).toHaveBeenCalledWith(180); // 200 → nearest 90
  });

  it('shows a Mixed placeholder and parks the range at the midpoint', () => {
    const { getByTestId } = render(
      <Slider
        label="Size"
        value={0}
        onCommit={vi.fn()}
        min={0}
        max={200}
        isMixed
        data-testid="sz"
      />,
    );
    const num = getByTestId('sz-input') as HTMLInputElement;
    expect(num.value).toBe('');
    expect(num.placeholder).toBe('Mixed');
    const range = getByTestId('sz').querySelector(
      'input[type="range"]',
    ) as HTMLInputElement;
    expect(range.value).toBe('100'); // (0 + 200) / 2
  });
});
