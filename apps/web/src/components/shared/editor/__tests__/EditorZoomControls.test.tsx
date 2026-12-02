import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
} from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { EditorZoomControls } from '../EditorZoomControls';
import enMessages from '../../../../../messages/en.json';

/** Render under the en-locale provider (the controls use useTranslations). */
function render(ui: React.ReactElement): ReturnType<typeof rtlRender> {
  return rtlRender(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

const noop = (): void => undefined;

describe('EditorZoomControls', () => {
  it('renders the rounded zoom percentage with tabular numerals', () => {
    render(
      <EditorZoomControls
        zoom={0.756}
        onZoomIn={noop}
        onZoomOut={noop}
        onFit={noop}
        testIds={{ label: 'zoom-label' }}
      />,
    );
    const label = screen.getByTestId('zoom-label');
    expect(label.textContent).toBe('76%');
    expect(label.className).toContain('tabular-nums');
  });

  it('exposes labelled zoom in / out / fit buttons that fire their handlers', () => {
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    const onFit = vi.fn();
    render(
      <EditorZoomControls
        zoom={1}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onFit={onFit}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }));
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(onZoomOut).toHaveBeenCalledTimes(1);
    expect(onFit).toHaveBeenCalledTimes(1);
  });

  it('renders the optional 100% reset button only when onReset is given', () => {
    render(
      <EditorZoomControls zoom={2} onZoomIn={noop} onZoomOut={noop} onFit={noop} />,
    );
    expect(screen.queryByRole('button', { name: 'Zoom 100%' })).toBeNull();

    cleanup();
    const onReset = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <EditorZoomControls
          zoom={2}
          onZoomIn={noop}
          onZoomOut={noop}
          onFit={noop}
          onReset={onReset}
        />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Zoom 100%' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('applies the per-host test ids', () => {
    render(
      <EditorZoomControls
        zoom={1}
        onZoomIn={noop}
        onZoomOut={noop}
        onFit={noop}
        testIds={{
          zoomIn: 'composer-zoom-in',
          zoomOut: 'composer-zoom-out',
          fit: 'composer-fit',
        }}
      />,
    );
    expect(screen.getByTestId('composer-zoom-in')).toBeTruthy();
    expect(screen.getByTestId('composer-zoom-out')).toBeTruthy();
    expect(screen.getByTestId('composer-fit')).toBeTruthy();
  });
});
