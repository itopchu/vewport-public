import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react';

// next/link → plain anchor for the jsdom render.
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }): JSX.Element => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// eslint-disable-next-line import/first
import { HelpHint } from '../HelpHint';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('HelpHint', () => {
  it('renders a labelled trigger and hides the panel by default', () => {
    render(<HelpHint testId="hh" label="Help: thing" text="Explanation." />);
    const trigger = screen.getByTestId('hh');
    expect(trigger.getAttribute('aria-label')).toBe('Help: thing');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('hh-panel')).toBeNull();
  });

  it('opens the panel on click and shows the text', () => {
    render(<HelpHint testId="hh" label="Help" text="Explanation." />);
    fireEvent.click(screen.getByTestId('hh'));
    expect(screen.getByTestId('hh-panel')).toBeTruthy();
    expect(screen.getByText('Explanation.')).toBeTruthy();
  });

  it('renders a learn-more link when a href is given', () => {
    render(
      <HelpHint
        testId="hh"
        label="Help"
        text="Body"
        learnMoreHref="/help#designs"
        learnMoreLabel="Learn more"
      />,
    );
    fireEvent.click(screen.getByTestId('hh'));
    const link = screen.getByTestId('hh-learn-more');
    expect(link.getAttribute('href')).toBe('/help#designs');
    expect(link.textContent).toContain('Learn more');
  });

  it('closes on Escape', () => {
    render(<HelpHint testId="hh" label="Help" text="Body" />);
    fireEvent.click(screen.getByTestId('hh'));
    expect(screen.getByTestId('hh-panel')).toBeTruthy();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(screen.queryByTestId('hh-panel')).toBeNull();
  });
});
