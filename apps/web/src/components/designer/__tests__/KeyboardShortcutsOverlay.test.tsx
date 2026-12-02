import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render as rtlRender,
  screen,
} from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import {
  KeyboardShortcutsOverlay,
  SHORTCUTS_TOGGLE_EVENT,
} from '../KeyboardShortcutsOverlay';
import enMessages from '../../../../messages/en.json';

/** Render under the en-locale i18n provider (the overlay uses useTranslations). */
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

describe('KeyboardShortcutsOverlay', () => {
  it('renders nothing in its closed default state', () => {
    render(<KeyboardShortcutsOverlay />);
    expect(screen.queryByTestId('keyboard-shortcuts-overlay')).toBeNull();
  });

  it('opens when ? is pressed', () => {
    render(<KeyboardShortcutsOverlay />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    expect(screen.getByTestId('keyboard-shortcuts-overlay')).toBeTruthy();
    expect(screen.getByText('Keyboard shortcuts')).toBeTruthy();
  });

  it('closes when ? is pressed again', () => {
    render(<KeyboardShortcutsOverlay />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    expect(screen.getByTestId('keyboard-shortcuts-overlay')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    expect(screen.queryByTestId('keyboard-shortcuts-overlay')).toBeNull();
  });

  it('closes when Esc is pressed while open', () => {
    render(<KeyboardShortcutsOverlay />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByTestId('keyboard-shortcuts-overlay')).toBeNull();
  });

  it('closes when the X button is clicked', () => {
    render(<KeyboardShortcutsOverlay />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    fireEvent.click(screen.getByTestId('keyboard-shortcuts-close'));
    expect(screen.queryByTestId('keyboard-shortcuts-overlay')).toBeNull();
  });

  it('opens when the SHORTCUTS_TOGGLE_EVENT custom event fires', () => {
    render(<KeyboardShortcutsOverlay />);
    act(() => {
      window.dispatchEvent(new Event(SHORTCUTS_TOGGLE_EVENT));
    });
    expect(screen.getByTestId('keyboard-shortcuts-overlay')).toBeTruthy();
  });

  it('does NOT toggle when ? is pressed inside an input field', () => {
    render(
      <>
        <input data-testid="text-field" />
        <KeyboardShortcutsOverlay />
      </>,
    );
    const input = screen.getByTestId('text-field');
    input.focus();
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: '?', bubbles: true }),
      );
    });
    expect(screen.queryByTestId('keyboard-shortcuts-overlay')).toBeNull();
  });

  it('lists every shortcut group', () => {
    render(<KeyboardShortcutsOverlay />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    for (const heading of [
      'Selection',
      'History',
      'Clipboard',
      'Grouping',
      'Save',
      'Zoom + pan',
      'Insert',
      'Help',
    ]) {
      expect(screen.getByText(heading)).toBeTruthy();
    }
  });
});
