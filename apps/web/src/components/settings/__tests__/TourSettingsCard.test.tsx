import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';

// Mock uiStore — supplies tourCompleted + a startTour spy.
interface MockState {
  tourCompleted: boolean;
  startTour: () => void;
}
const mockState: MockState = {
  tourCompleted: false,
  startTour: vi.fn(),
};
vi.mock('@/stores/uiStore', () => ({
  useUIStore: <T,>(selector: (s: MockState) => T): T => selector(mockState),
}));

// Mock next-intl with a tiny in-test catalog that mirrors settings.tour
// keys. We resolve "<ns>.<key>" against this catalog so the rendered UI
// keeps showing the same English copy the original assertions check for.
const TOUR_CATALOG: Record<string, string> = {
  'settings.tour.title': 'Show me around again',
  'settings.tour.description':
    'Replay the 5-step tour through Media → Designs → Playlists → Screens → Schedules.',
  'settings.tour.body.completed':
    'You completed the tour earlier. Click below to walk through it again — useful when onboarding a new teammate.',
  'settings.tour.body.pending':
    'You have not finished the tour yet. Start it now to get a quick overview of how the workspace fits together.',
  'settings.tour.cta.replay': 'Replay the tour',
  'settings.tour.cta.start': 'Start the tour',
};
vi.mock('next-intl', () => ({
  useTranslations: (ns: string) => (key: string) =>
    TOUR_CATALOG[`${ns}.${key}`] ?? `${ns}.${key}`,
  useLocale: (): string => 'en',
}));

// eslint-disable-next-line import/first
import { TourSettingsCard } from '../TourSettingsCard';

beforeEach(() => {
  mockState.tourCompleted = false;
  mockState.startTour = vi.fn();
});

afterEach(() => {
  cleanup();
});

describe('TourSettingsCard', () => {
  it('renders the card with the not-yet-completed copy', () => {
    mockState.tourCompleted = false;
    render(<TourSettingsCard />);
    expect(screen.getByTestId('settings-tour-card')).toBeTruthy();
    expect(screen.getByText('Show me around again')).toBeTruthy();
    expect(
      screen.getByText(
        /You have not finished the tour yet\. Start it now to get a quick overview/i,
      ),
    ).toBeTruthy();
    // Button label adapts to state.
    const btn = screen.getByTestId('settings-tour-restart-button');
    expect(btn.textContent).toContain('Start the tour');
  });

  it('switches copy + button label after completion', () => {
    mockState.tourCompleted = true;
    render(<TourSettingsCard />);
    expect(
      screen.getByText(
        /You completed the tour earlier\. Click below to walk through it again/i,
      ),
    ).toBeTruthy();
    const btn = screen.getByTestId('settings-tour-restart-button');
    expect(btn.textContent).toContain('Replay the tour');
  });

  it('clicking the button calls startTour', () => {
    render(<TourSettingsCard />);
    fireEvent.click(screen.getByTestId('settings-tour-restart-button'));
    expect(mockState.startTour).toHaveBeenCalledOnce();
  });
});
