import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Square } from 'lucide-react';
import { EditorToolButton } from '../EditorToolButton';

afterEach(() => {
  cleanup();
});

describe('EditorToolButton', () => {
  it('renders a button with the required accessible name mirrored as title', () => {
    render(
      <EditorToolButton ariaLabel="Toggle grid" data-testid="btn">
        <Square aria-hidden />
      </EditorToolButton>,
    );
    const btn = screen.getByTestId('btn');
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.getAttribute('type')).toBe('button');
    expect(btn.getAttribute('aria-label')).toBe('Toggle grid');
    expect(btn.getAttribute('title')).toBe('Toggle grid');
  });

  it('lets a separate title override the hover text but not the accessible name', () => {
    render(
      <EditorToolButton
        ariaLabel="Group"
        title="Select 2+ elements to group"
        data-testid="btn"
      >
        <Square aria-hidden />
      </EditorToolButton>,
    );
    const btn = screen.getByTestId('btn');
    expect(btn.getAttribute('aria-label')).toBe('Group');
    expect(btn.getAttribute('title')).toBe('Select 2+ elements to group');
  });

  it('omits aria-pressed for plain action buttons', () => {
    render(
      <EditorToolButton ariaLabel="Undo" data-testid="btn">
        <Square aria-hidden />
      </EditorToolButton>,
    );
    expect(screen.getByTestId('btn').hasAttribute('aria-pressed')).toBe(false);
  });

  it('announces toggles via aria-pressed and renders the active treatment', () => {
    render(
      <>
        <EditorToolButton ariaLabel="Snap on" active data-testid="on">
          <Square aria-hidden />
        </EditorToolButton>
        <EditorToolButton ariaLabel="Snap off" active={false} data-testid="off">
          <Square aria-hidden />
        </EditorToolButton>
      </>,
    );
    const on = screen.getByTestId('on');
    const off = screen.getByTestId('off');
    expect(on.getAttribute('aria-pressed')).toBe('true');
    expect(off.getAttribute('aria-pressed')).toBe('false');
    expect(on.className).toContain('bg-bg-tertiary');
    expect(on.className).toContain('ring-1');
    expect(off.className).not.toContain('ring-1');
  });

  it('fires onClick, and not while disabled', () => {
    const onClick = vi.fn();
    render(
      <EditorToolButton ariaLabel="Redo" onClick={onClick} data-testid="btn">
        <Square aria-hidden />
      </EditorToolButton>,
    );
    fireEvent.click(screen.getByTestId('btn'));
    expect(onClick).toHaveBeenCalledTimes(1);

    cleanup();
    const onClickDisabled = vi.fn();
    render(
      <EditorToolButton
        ariaLabel="Redo"
        onClick={onClickDisabled}
        disabled
        data-testid="btn"
      >
        <Square aria-hidden />
      </EditorToolButton>,
    );
    const btn = screen.getByTestId('btn');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(btn);
    expect(onClickDisabled).not.toHaveBeenCalled();
  });
});
