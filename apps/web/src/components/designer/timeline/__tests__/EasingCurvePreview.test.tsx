import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { EasingCurvePreview } from '../EasingCurvePreview';

describe('EasingCurvePreview', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders an SVG path whose `d` starts at (0,24) and ends at (40,0)', () => {
    const { getByTestId } = render(<EasingCurvePreview easing="linear" />);
    const svg = getByTestId('easing-curve-preview');
    const path = svg.querySelector('path');
    expect(path).toBeTruthy();
    const d = path?.getAttribute('d') ?? '';
    expect(d.startsWith('M0,24')).toBe(true);
    expect(d.endsWith('40,0')).toBe(true);
  });

  it('different easings produce different `d` attributes', () => {
    const { getByTestId, unmount } = render(
      <EasingCurvePreview easing="linear" />,
    );
    const linearD = getByTestId('easing-curve-preview').querySelector('path')
      ?.getAttribute('d');
    unmount();

    const { getByTestId: getByTestId2 } = render(
      <EasingCurvePreview easing="ease-in-out" />,
    );
    const easeInOutD = getByTestId2('easing-curve-preview').querySelector(
      'path',
    )?.getAttribute('d');

    expect(linearD).toBeTruthy();
    expect(easeInOutD).toBeTruthy();
    expect(linearD).not.toBe(easeInOutD);
  });

  it('exposes data-easing equal to the prop value', () => {
    const { getByTestId } = render(<EasingCurvePreview easing="ease-in" />);
    const svg = getByTestId('easing-curve-preview');
    expect(svg.getAttribute('data-easing')).toBe('ease-in');
  });
});
